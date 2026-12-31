// Public page behind the Unsubscribe link in every outreach email: /unsubscribe/<code>.
// GET only shows a button. Mail scanners open every link in an email, so nothing may change until someone presses it.
const A = require('../lib/auth');

const VIEWS = {
  ask: [200, 'Unsubscribe', 'Stop getting emails from 413 Solution at this address.'],
  done: [200, 'You are unsubscribed', '413 Solution will not email you again.'],
  bad: [404, 'This link did not work', 'Reply to the email with the word unsubscribe and we will take you off the list.'],
  error: [500, 'That did not go through', 'Try again in a minute, or reply to the email with the word unsubscribe.'],
};

module.exports = async (req, res) => {
  const code = String((req.query && req.query.code) || '');
  let view = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(code) ? 'ask' : 'bad';
  if (view === 'ask' && req.method === 'POST') {
    try { view = (await A.rest('rpc/crm_unsubscribe', { method: 'POST', body: { p_token: code } })) === true ? 'done' : 'bad'; }
    catch (e) { console.error('unsubscribe failed', e.message); view = 'error'; }
  }
  const [status, title, text] = VIEWS[view];
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}, 413 Solution</title>
<style>
body{margin:0;background:#fff;color:#2B3238;font:17px/1.5 Poppins,system-ui,-apple-system,'Segoe UI',Arial,sans-serif}
main{max-width:26rem;margin:0 auto;padding:15vh 24px 48px}
img{display:block;width:204px;height:auto;margin:0 0 32px -3px}
h1{font-size:26px;line-height:1.25;margin:0 0 8px}
p{margin:0}
button{margin-top:28px;min-height:48px;padding:0 28px;border:0;border-radius:8px;background:#2E6194;color:#fff;font:inherit;font-weight:600;cursor:pointer}
button:hover{background:#264F79}
button:focus-visible{outline:3px solid #2B3238;outline-offset:3px}
</style></head>
<body><main><img src="/assets/logo-email.png" alt="413 Solution" width="621" height="140"><h1>${title}</h1><p>${text}</p>${
  view === 'ask' || view === 'error' ? '<form method="post"><button>Unsubscribe</button></form>' : ''}</main></body></html>`);
};
