// Turns automatic sending on and off. Owner only.
// POST {code, verifier}: the answer from Microsoft's sign-in window (signIn in tools/crm.html). Keeps the sign-in on the server.
// DELETE: forgets it. Approved emails then wait for the Send button again.
const A = require('../lib/auth');
const M = require('../lib/microsoft');
const { FROM } = require('../lib/outbox');

const settings = body => A.rest('crm_settings?id=eq.1', { method: 'PATCH', prefer: 'return=minimal', body });

module.exports = async (req, res) => {
  if (!['POST', 'DELETE'].includes(req.method)) { res.setHeader('Allow', 'POST, DELETE'); return A.send(res, 405, { error: 'Method not allowed' }); }
  if (!await A.requireRole(req, res, ['owner']) || !A.requireService(res)) return;
  try {
    if (req.method === 'DELETE') {
      await settings({ auto_on_at: null, auto_note: null });
      await A.rest('crm_mail_login?id=eq.1', { method: 'DELETE', prefer: 'return=minimal' });
      return A.send(res, 200, {});
    }
    const { code, verifier } = req.body || {};
    const d = await M.token(req.headers, { grant_type: 'authorization_code', code: String(code), code_verifier: String(verifier), redirect_uri: 'https://tools.413solution.com/mailbox' });
    const who = String(M.claims(d.id_token || '').preferred_username).toLowerCase();
    if (who !== FROM) return A.send(res, 409, { error: 'You signed in to Microsoft as someone else. Sign in as ' + FROM + '.' });
    await A.rest('crm_mail_login', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { id: 1, refresh_token: d.refresh_token, saved_at: new Date() } });
    await settings({ auto_on_at: new Date(), auto_note: null });
    A.send(res, 200, {});
  } catch (err) {
    console.error('mailbox', req.method, err.message);
    A.send(res, 502, { error: err.message });
  }
};
