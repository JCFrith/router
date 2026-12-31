// POST {id, to, subject, body}: sends one saved outreach email from the 413 mailbox. Owner only, one email per call.
// The message is built here from the database. The browser's copy only proves the sender read the current version.
// No password is stored: Microsoft trusts the short-lived identity Vercel gives the production site.
const A = require('../lib/auth');
const Mail = require('../assets/mail');

const FROM = 'chase@413solution.com';
const post = (url, headers, body) => fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(30000) });

// Returns the reason this email must not go out, or null.
function refuse(e, c, address, seen) {
  if (!e || !c) return 'That email is no longer in the CRM.';
  if (e.sent_on) return 'That email already went out.';
  if (seen.to !== c.email || seen.subject !== e.subject || seen.body !== e.body) return 'This email changed after the page loaded. Read it again, then press Send.';
  if (c.status !== 'ok') return c.name + ' is not OK to email.' + (c.status_note ? ' ' + c.status_note : '');
  if (!c.email) return c.name + ' has no email address.';
  if (!['new', 'emailed'].includes(c.crm_businesses.stage)) return 'This business is past the cold email stage.';
  if (c.crm_emails.some(x => x.reply_kind)) return c.name + ' already answered.';
  if (c.crm_emails.some(x => x.step < e.step && !x.sent_on)) return 'An earlier email to ' + c.name + ' has not gone out yet.';
  if (!(e.subject || '').trim() || !(e.body || '').trim()) return 'This email needs a subject and text.';
  if (!Mail.footer(address)) return 'Add a mailing address first.';
  return null;
}

async function microsoftToken(req) {
  const r = await post('https://login.microsoftonline.com/' + process.env.MS_TENANT_ID + '/oauth2/v2.0/token', {}, new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: process.env.MS_CLIENT_ID,
    scope: 'https://graph.microsoft.com/.default',
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    client_assertion: req.headers['x-vercel-oidc-token'] || '',
  }));
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('Microsoft refused the sign-in: ' + String(d.error_description || r.status).split(/\r?\n| Trace ID/)[0]);
  return d.access_token;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return A.send(res, 405, { error: 'Method not allowed' }); }
  const caller = await A.requireRole(req, res, ['owner']);
  if (!caller) return;
  if (!process.env.MS_TENANT_ID || !process.env.MS_CLIENT_ID) return A.send(res, 503, { error: 'Sending is not set up yet.' });
  const seen = req.body || {}, id = Number(seen.id);
  if (!Number.isSafeInteger(id) || id < 1) return A.send(res, 400, { error: 'Which email?' });
  const db = (path, method, body) => A.rest(path, { method, body, token: caller.token });
  const row = 'crm_emails?id=eq.' + id;

  let e, c, address, token;
  const on = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  try {
    [e] = await db(row + '&select=id,step,subject,body,sent_on,contact_id');
    if (e) [c] = await db('crm_contacts?id=eq.' + e.contact_id + '&select=id,name,email,status,status_note,unsub_token,business_id,crm_businesses(stage),crm_emails(step,sent_on,reply_kind)');
    address = ((await db('crm_settings?id=eq.1&select=mailing_address'))[0] || {}).mailing_address;
    const why = refuse(e, c, address, seen);
    if (why) return A.send(res, 409, { error: why });
    token = await microsoftToken(req);
    // Mark it sent before sending. Only one call can win this, so a double press cannot send twice.
    if (!(await db(row + '&sent_on=is.null', 'PATCH', { sent_on: on })).length) return A.send(res, 409, { error: 'That email already went out.' });
  } catch (err) {
    console.error('send stopped before sending', err.message);
    return A.send(res, 502, { error: 'Not sent. ' + err.message });
  }

  let status = 0, reason = '';
  try {
    const r = await post('https://graph.microsoft.com/v1.0/users/' + FROM + '/sendMail', { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, JSON.stringify({
      message: { subject: e.subject.trim(), body: { contentType: 'HTML', content: Mail.html(e.body, address, c.unsub_token) }, toRecipients: [{ emailAddress: { address: c.email } }] },
    }));
    status = r.status;
    if (!r.ok) reason = ((await r.json()).error || {}).message || '';
  } catch (err) { reason = reason || err.message; }
  if (status === 202) return A.send(res, 200, { sent_on: on });
  console.error('sendMail failed', status, reason);

  // Microsoft said no: nothing went out, so take the mark off again.
  if (status >= 400 && status < 500) {
    try { await db(row, 'PATCH', { sent_on: null }); }
    catch (err) { return A.send(res, 502, { error: 'Not sent, but the CRM still shows it as sent. Open the business and use Fix the date to clear it.' }); }
    return A.send(res, 502, { error: 'Not sent. Microsoft said: ' + (reason || status) });
  }
  // No clear answer: it may have gone out. Leaving it marked is the only way to be sure nobody gets it twice.
  const note = 'Microsoft did not confirm email ' + e.step + ' to ' + c.name + '. Look in Sent Items in Outlook. If it is not there, use Fix the date to clear it, then send again.';
  await db('crm_notes', 'POST', { business_id: c.business_id, body: note }).catch(() => {});
  return A.send(res, 502, { error: note });
};
