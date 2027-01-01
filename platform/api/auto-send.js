// Sends approved emails on their planned date, without anyone signed in. Vercel runs it on the schedule in vercel.json.
// It has no public address. Sending rules are in lib/outbox.js. What it needs from the owner goes in crm_settings.auto_note.
const A = require('../lib/auth');
const M = require('../lib/microsoft');
const { central, deliver } = require('../lib/outbox');

const db = (path, method, body, prefer) => A.rest(path, { method, body, prefer });
const settings = body => db('crm_settings?id=eq.1', 'PATCH', body, 'return=minimal');

async function run(headers) {
  const now = Date.now(), today = central(now);
  const [s] = await db('crm_settings?id=eq.1&select=auto_on_at,replies_checked_at');
  const { iss, sub, aud } = M.claims(M.vercelPass(headers));
  console.log('auto-send', JSON.stringify({ on: !!s.auto_on_at, iss, sub, aud }));
  if (!s.auto_on_at) return;

  const next = async skip => (await db('crm_emails?sent_on=is.null&approved_at=not.is.null&planned_on=lte.' + today +
    '&select=id,crm_contacts!inner(status,crm_businesses!inner(stage))&crm_contacts.status=eq.ok&crm_contacts.crm_businesses.stage=in.(new,emailed)&order=planned_on,step,id')).find(e => !skip.includes(e.id));
  let note = null, off = false;
  const sent = [], tried = [];
  try {
    const [login] = await db('crm_mail_login?select=refresh_token');
    if (!login) { off = true; throw new Error('There is no Microsoft sign-in.'); }
    const t = await M.token(headers, { grant_type: 'refresh_token', refresh_token: login.refresh_token }).catch(err => { off = !!err.ended; throw new Error('Microsoft said: ' + err.message); });
    // Each use gives a new sign-in that lasts another 90 days.
    await db('crm_mail_login?id=eq.1', 'PATCH', { refresh_token: t.refresh_token, saved_at: new Date() }, 'return=minimal');
    let e = await next(tried);
    // Someone may have said no overnight. Without that check, their next email must not go out.
    if (e && (!s.replies_checked_at || central(s.replies_checked_at) !== today)) throw new Error('The inbox was not checked for replies today, so nothing went out.');
    for (; e; e = await next(tried)) {
      tried.push(e.id);
      const [status, out] = await deliver(db, e.id, t.access_token);
      if (status === 200) sent.push(e.id);
      if (out.late || status === 502) note = out.late || out.error;
      if (status === 502) break;
    }
  } catch (err) { note = err.message; }
  console.log('auto-send done', JSON.stringify({ sent, tried: tried.length, note }));
  await settings({ auto_ran_at: new Date(now), auto_note: note, ...(off && { auto_on_at: null }) });
}

exports.POST = async request => { await run(request.headers); return new Response(null, { status: 200 }); };
