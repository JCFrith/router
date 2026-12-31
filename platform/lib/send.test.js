// node --test platform/lib/send.test.js      Checks api/send.js against a pretend database and a pretend Microsoft. Sends nothing.
const test = require('node:test');
const assert = require('node:assert');
Object.assign(process.env, { SUPABASE_URL: 'http://db.test', SUPABASE_ANON_KEY: 'anon', MS_TENANT_ID: 'tenant', MS_CLIENT_ID: 'client' });
const handler = require('../api/send');

const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
// One press of Send. `o` changes the starting data or how Microsoft answers.
async function press(o = {}, times = 1) {
  const e = { id: 7, step: 1, subject: 'Hello', body: 'Hi <b>,\n\nPitch.', sent_on: null, contact_id: 3, ...o.email };
  const c = { id: 3, name: 'Pat', email: 'pat@shop.test', status: 'ok', status_note: null, unsub_token: 'tok', business_id: 1,
    crm_businesses: { stage: 'new' }, crm_emails: [{ step: 1, sent_on: null, reply_kind: null }], ...o.contact };
  const log = { sent: [], notes: 0, assertion: null };
  global.fetch = async (url, opt = {}) => {
    url = String(url);
    const body = typeof opt.body === 'string' ? JSON.parse(opt.body) : opt.body;
    if (url.includes('/auth/v1/user')) return json(200, { id: 'u', app_metadata: { role: o.role || 'owner' } });
    if (url.includes('login.microsoftonline.com')) {
      log.assertion = body.get('client_assertion');
      return o.login ? json(401, { error_description: 'AADSTS700213: No match. Trace ID: x' }) : json(200, { access_token: 'ms' });
    }
    if (url.includes('graph.microsoft.com')) {
      if (o.graph === 'timeout') throw new Error('timed out');
      if (!o.graph) log.sent.push({ url, ...body.message });
      return o.graph ? json(o.graph, { error: { message: 'Access is denied.' } }) : json(202);
    }
    if (url.includes('crm_settings')) return json(200, [{ mailing_address: 'address' in o ? o.address : 'Co\nPO Box 1' }]);
    if (url.includes('crm_contacts')) return json(200, [c]);
    if (url.includes('crm_notes')) { log.notes++; return json(201, []); }
    if (opt.method === 'PATCH') {
      if (url.includes('sent_on=is.null') && e.sent_on) return json(200, []);
      e.sent_on = body.sent_on; return json(200, [e]);
    }
    return json(200, [{ ...e }]);
  };
  const call = async () => {
    const res = { setHeader() {}, end(t) { this.body = JSON.parse(t); } };
    await handler({ method: 'POST', headers: { authorization: 'Bearer t', 'x-vercel-oidc-token': 'vercel' },
      body: { id: 7, to: c.email, subject: e.subject, body: e.body, ...o.seen } }, res);
    return res;
  };
  return { e, log, res: await Promise.all(Array.from({ length: times }, call)) };
}

const quiet = console.error;
test.before(() => { console.error = () => {}; });
test.after(() => { console.error = quiet; });

test('sends the finished email from the 413 mailbox and marks it sent', async () => {
  const { e, log, res } = await press();
  assert.equal(res[0].statusCode, 200);
  assert.equal(log.sent.length, 1);
  const m = log.sent[0];
  assert.equal(m.url, 'https://graph.microsoft.com/v1.0/users/chase@413solution.com/sendMail');
  assert.deepEqual(m.toRecipients, [{ emailAddress: { address: 'pat@shop.test' } }]);
  assert.match(m.body.content, /Hi &lt;b&gt;,[\s\S]*logo-email\.png[\s\S]*Co \| PO Box 1[\s\S]*\/unsubscribe\/tok"/);
  assert.match(e.sent_on, /^\d{4}-\d\d-\d\d$/);
  assert.equal(log.assertion, 'vercel');
});

test('two presses at the same moment send one email', async () => {
  const { log, res } = await press({}, 2);
  assert.equal(log.sent.length, 1);
  assert.deepEqual(res.map(r => r.statusCode).sort(), [200, 409]);
});

test('refuses anything that must not go out', async () => {
  const cases = {
    'not the owner': { role: 'admin' },
    'not approved': { contact: { status: 'review' } },
    'unsubscribed': { contact: { status: 'stopped' } },
    'on hold': { contact: { status: 'hold' } },
    'no address': { contact: { email: null } },
    'already sent': { email: { sent_on: '2026-12-31' } },
    'answered': { contact: { crm_emails: [{ step: 1, sent_on: '2026-12-30', reply_kind: 'later' }] } },
    'out of order': { email: { step: 2 }, contact: { crm_emails: [{ step: 1, sent_on: null, reply_kind: null }] } },
    'lead or deal': { contact: { crm_businesses: { stage: 'firm' } } },
    'no footer address': { address: null },
    'no text': { email: { body: ' ' } },
    'text changed since it was read': { seen: { body: 'Older words' } },
    'address changed since it was read': { seen: { to: 'old@shop.test' } },
  };
  for (const [name, o] of Object.entries(cases)) {
    const { e, log, res } = await press(o);
    assert.equal(log.sent.length, 0, name);
    assert.ok([403, 409].includes(res[0].statusCode), name + ' ' + res[0].statusCode);
    assert.equal(e.sent_on, (o.email || {}).sent_on || null, name);
  }
});

test('a clear no from Microsoft leaves the email unsent', async () => {
  for (const o of [{ login: 1 }, { graph: 403 }, { graph: 429 }]) {
    const { e, res } = await press(o);
    assert.equal(e.sent_on, null);
    assert.match(res[0].body.error, /^Not sent\. .*(AADSTS700213: No match\.|Access is denied\.)$/);
  }
});

test('no clear answer keeps the email marked sent and leaves a note', async () => {
  for (const graph of ['timeout', 503]) {
    const { e, log, res } = await press({ graph });
    assert.ok(e.sent_on);
    assert.equal(log.notes, 1);
    assert.match(res[0].body.error, /Sent Items/);
  }
});

test('does nothing until Microsoft is set up', async () => {
  const id = process.env.MS_CLIENT_ID;
  delete process.env.MS_CLIENT_ID;
  const { e, log, res } = await press();
  process.env.MS_CLIENT_ID = id;
  assert.equal(res[0].statusCode, 503);
  assert.equal(log.sent.length, 0);
  assert.equal(e.sent_on, null);
});
