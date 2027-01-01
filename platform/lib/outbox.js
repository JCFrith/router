// Sends one saved outreach email from the 413 mailbox and keeps the CRM straight. Used by the Send button (api/send.js)
// and by automatic sending (api/auto-send.js), so both follow the same rules.
// The message is built here from the database, from words the owner approved (crm_emails.approved_at).
const Mail = require('../assets/mail');

const FROM = 'chase@413solution.com';
// A moment as a date in Central time, where 413 works.
const central = t => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });

// Returns the reason this email must not go out, or null. `seen` is what the sender had on the screen, when a person sends it.
function refuse(e, c, address, seen, on) {
  if (!e || !c) return 'That email is no longer in the CRM.';
  if (e.sent_on) return 'That email already went out.';
  if (seen && (seen.to !== c.email || seen.subject !== e.subject || seen.body !== e.body)) return 'This email changed after the page loaded. Read it again, then press Send.';
  if (c.status !== 'ok') return c.name + ' is not OK to email.' + (c.status_note ? ' ' + c.status_note : '');
  if (!e.approved_at) return 'You have not approved this email yet.';
  if (!c.email) return c.name + ' has no email address.';
  if (!['new', 'emailed'].includes(c.crm_businesses.stage)) return 'This business is past the cold email stage.';
  if (c.crm_emails.some(x => x.reply_kind)) return c.name + ' already answered.';
  if (c.crm_emails.some(x => x.step < e.step && !x.sent_on)) return 'An earlier email to ' + c.name + ' has not gone out yet.';
  if (!seen && c.crm_emails.some(x => x.sent_on && Date.parse(on) - Date.parse(x.sent_on) < 2 * 864e5)) return 'The last email to ' + c.name + ' only just went out.';
  if (!(e.subject || '').trim() || !(e.body || '').trim()) return 'This email needs a subject and text.';
  if (!Mail.footer(address)) return 'Add a mailing address first.';
  return null;
}

// `db(path, method, body, prefer)` reads and writes the database. `pass` is a Microsoft pass that can only send mail as the
// person who signed in: never store or log it. Returns [status, answer]: 200 sent, 409 must not go out now, 502 something broke.
async function deliver(db, id, pass, seen) {
  const row = 'crm_emails?id=eq.' + id, on = central(Date.now());
  let e, c, address;
  try {
    [e] = await db(row + '&select=id,step,subject,body,planned_on,sent_on,approved_at,contact_id');
    if (e) [c] = await db('crm_contacts?id=eq.' + e.contact_id + '&select=id,name,email,status,status_note,unsub_token,business_id,crm_businesses(stage,name),crm_emails(step,sent_on,reply_kind)');
    const s = (await db('crm_settings?id=eq.1&select=mailing_address,bounces_seen'))[0] || {};
    address = s.mailing_address;
    const why = refuse(e, c, address, seen, on);
    if (why) return [409, { error: why }];
    if (!Mail.isTest(c.crm_businesses.name)) {
      const sent = await db('crm_emails?sent_on=not.is.null&select=id,sent_on,reply_kind,crm_contacts!inner(crm_businesses!inner(name))');
      const stop = Mail.today(sent.map(x => ({ ...x, business: x.crm_contacts.crm_businesses.name })), on, s.bounces_seen).why;
      if (stop) return [409, { error: stop }];
    }
    // Mark it sent before sending. Only one call can win this, so a double press cannot send twice. The approval must still be
    // the one read above, so words changed in between cannot go out.
    if (!(await db(row + '&sent_on=is.null&approved_at=eq.' + encodeURIComponent(e.approved_at), 'PATCH', { sent_on: on })).length) return [409, { error: 'That email already went out, or it just changed.' }];
  } catch (err) {
    console.error('send stopped before sending', err.message);
    return [502, { error: 'Not sent. ' + err.message }];
  }

  let status = 0, reason = '';
  try {
    const r = await fetch('https://graph.microsoft.com/v1.0/users/' + FROM + '/sendMail', { method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + pass, 'Content-Type': 'application/json' }, body: JSON.stringify({
        message: { subject: e.subject.trim(), body: { contentType: 'HTML', content: Mail.html(e.body, address, c.unsub_token) }, toRecipients: [{ emailAddress: { address: c.email } }] },
      }) });
    status = r.status;
    if (!r.ok) reason = ((await r.json()).error || {}).message || '';
  } catch (err) { reason = reason || err.message; }

  if (status === 202) {
    try {
      const rest = await db('crm_emails?sent_on=is.null&planned_on=not.is.null&select=contact_id,step,planned_on,crm_contacts!inner(business_id)&crm_contacts.business_id=eq.' + c.business_id);
      const moved = Mail.later(rest, e, on);
      if (moved.length) await db('crm_emails?on_conflict=contact_id,step', 'POST', moved, 'resolution=merge-duplicates,return=minimal');
    } catch (err) {
      console.error('later dates did not move', err.message);
      return [200, { sent_on: on, late: 'The later dates for this business did not move: ' + err.message }];
    }
    return [200, { sent_on: on }];
  }
  console.error('sendMail failed', status, reason);

  // Microsoft said no: nothing went out, so take the mark off again.
  if (status >= 400 && status < 500) {
    try { await db(row, 'PATCH', { sent_on: null }); }
    catch (err) { return [502, { error: 'Not sent, but the CRM still shows it as sent. Open the business and use Fix the date to clear it.' }]; }
    return [502, { error: 'Not sent. Microsoft said: ' + (reason || status) }];
  }
  // No clear answer: it may have gone out. Leaving it marked is the only way to be sure nobody gets it twice.
  const note = 'Microsoft did not confirm email ' + e.step + ' to ' + c.name + '. Look in Sent Items in Outlook. If it is not there, use Fix the date to clear it, then send again.';
  await db('crm_notes', 'POST', { business_id: c.business_id, body: note }).catch(() => {});
  return [502, { error: note }];
}

module.exports = { FROM, central, deliver };
