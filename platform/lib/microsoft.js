// The owner's Microsoft sign-in, for automatic sending. Microsoft also wants to know which app is asking. Vercel gives every
// run a signed pass that says it comes from this project, and the app in Entra trusts that pass, so there is no app password to store.
const SCOPE = 'https://graph.microsoft.com/Mail.Send offline_access openid profile';

// `headers` is a plain object in a normal route and a Headers object in a scheduled one.
function vercelPass(headers) {
  const h = typeof headers.get === 'function' ? Object.fromEntries(headers) : headers;
  const ctx = ((globalThis[Symbol.for('@vercel/request-context')] || {}).get || (() => ({})))() || {};
  return h['x-vercel-oidc-token'] || (ctx.headers || {})['x-vercel-oidc-token'] || ctx.oidcToken || '';
}
const claims = jwt => { try { return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url')); } catch (e) { return {}; } };

// Trades a sign-in code or a kept sign-in for a pass that can send mail. `err.ended` means the owner has to sign in again.
async function token(headers, grant) {
  const r = await fetch('https://login.microsoftonline.com/' + process.env.MS_TENANT_ID + '/oauth2/v2.0/token', { method: 'POST', signal: AbortSignal.timeout(30000),
    body: new URLSearchParams({ client_id: process.env.MS_CLIENT_ID, scope: SCOPE, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: vercelPass(headers), ...grant }) });
  const d = await r.json().catch(() => ({}));
  if (d.access_token && d.refresh_token) return d;
  const err = new Error((d.error_description || d.error || 'no answer, ' + r.status).split(/\r?\n| Trace ID/)[0]);
  err.ended = ['invalid_grant', 'interaction_required'].includes(d.error);
  throw err;
}

module.exports = { vercelPass, claims, token };
