// POST {id, to, subject, body, microsoft}: sends one saved outreach email from the 413 mailbox. Owner only, one email per call.
// The browser's copy of the email only proves the sender read the current version.
// `microsoft` is the owner's own short-lived Microsoft pass, fresh from the browser. Never store or log it.
const A = require('../lib/auth');
const { deliver } = require('../lib/outbox');

module.exports = async (req, res) => {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return A.send(res, 405, { error: 'Method not allowed' }); }
  const caller = await A.requireRole(req, res, ['owner']);
  if (!caller) return;
  if (!process.env.MS_TENANT_ID || !process.env.MS_CLIENT_ID) return A.send(res, 503, { error: 'Sending is not set up yet.' });
  const seen = req.body || {}, id = Number(seen.id);
  if (!Number.isSafeInteger(id) || id < 1) return A.send(res, 400, { error: 'Which email?' });
  if (!/^[\w.~+/=-]+$/.test(seen.microsoft || '')) return A.send(res, 409, { error: 'Sign in to Microsoft first.' });
  const db = (path, method, body, prefer) => A.rest(path, { method, body, prefer, token: caller.token });
  A.send(res, ...await deliver(db, id, seen.microsoft, seen));
};
