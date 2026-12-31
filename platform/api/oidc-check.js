// Temporary, removed before merge: shows which identity Vercel gives a deployment. Never prints the token.
module.exports = (req, res) => {
  const p = String(req.headers['x-vercel-oidc-token'] || '').split('.')[1];
  const { iss, aud, sub } = p ? JSON.parse(Buffer.from(p, 'base64url')) : {};
  res.end(JSON.stringify({ found: !!p, iss, aud, sub }));
};
