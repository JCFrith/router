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
    crm_businesses: { stage: 'new', name: 'Shop' }, crm_emails: [{ step: 1, sent_on: null, reply_kind: null }], ...o.contact };
  const log = { sent: [], notes: 0 };
  global.fetch = async (url, opt = {}) => {
    url = String(url);
    const body = opt.body && JSON.parse(opt.body);
    if (url.includes('/auth/v1/user')) return json(200, { id: 'u', app_metadata: { role: o.role || 'owner' } });
    if (url.includes('graph.microsoft.com')) {
      if (o.graph === 'timeout') throw new Error('timed out');
      if (!o.graph) log.sent.push({ url, auth: opt.headers.Authorization, ...body.message });
      return o.graph ? json(o.graph, { error: { message: 'Access is denied.' } }) : json(202);
    }
    if (url.includes('sent_on=not.is.null')) return json(200, (o.out || []).map((x, i) => ({ id: i + 100, reply_kind: null, crm_contacts: { crm_businesses: { name: 'Shop' } }, ...x })));
    if (url.includes('crm_settings')) return json(200, [{ bounces_seen: o.bouncesSeen || 0, mailing_address: 'address' in o ? o.address : 'Co\nPO Box 1' }]);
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
    await handler({ method: 'POST', headers: { authorization: 'Bearer t' },
      body: { id: 7, to: c.email, subject: e.subject, body: e.body, microsoft: 'ms.pass', ...o.seen } }, res);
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
  assert.equal(m.auth, 'Bearer ms.pass');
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
    'lead or deal': { contact: { crm_businesses: { stage: 'firm', name: 'Shop' } } },
    'no footer address': { address: null },
    'no text': { email: { body: ' ' } },
    'text changed since it was read': { seen: { body: 'Older words' } },
    'address changed since it was read': { seen: { to: 'old@shop.test' } },
    'not signed in to Microsoft': { seen: { microsoft: undefined } },
    'broken Microsoft pass': { seen: { microsoft: 'ms\r\nX: 1' } },
  };
  for (const [name, o] of Object.entries(cases)) {
    const { e, log, res } = await press(o);
    assert.equal(log.sent.length, 0, name);
    assert.ok([403, 409].includes(res[0].statusCode), name + ' ' + res[0].statusCode);
    assert.equal(e.sent_on, (o.email || {}).sent_on || null, name);
  }
});

test('a clear no from Microsoft leaves the email unsent', async () => {
  for (const o of [{ graph: 401 }, { graph: 403 }, { graph: 429 }]) {
    const { e, res } = await press(o);
    assert.equal(e.sent_on, null);
    assert.match(res[0].body.error, /^Not sent\. Microsoft said: Access is denied\.$/);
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

test('keeps to the daily limit and pauses when emails bounce', async () => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  const ago = n => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10);
  const on = (n, day, x) => Array.from({ length: n }, () => ({ sent_on: day, ...x }));
  const bounce = { reply_kind: 'bounced' }, testCo = { crm_contacts: { crm_businesses: { name: '413 (test)' } } };
  const cases = [
    ['week 1, fifth', 200, { out: on(4, today) }],
    ['week 1, sixth', 409, { out: on(5, today) }, /already sent 5 emails today/],
    ['week 2, eighth', 200, { out: [...on(7, today), ...on(1, ago(7))] }],
    ['week 2, ninth', 409, { out: [...on(8, today), ...on(1, ago(7))] }, /already sent 8/],
    ['week 4, tenth', 200, { out: [...on(9, today), ...on(1, ago(21))] }],
    ['week 4, eleventh', 409, { out: [...on(10, today), ...on(1, ago(21))] }, /already sent 10/],
    ['test company does not count', 200, { out: on(9, today, testCo) }],
    ['test company is never held back', 200, { out: on(9, today, bounce), contact: { crm_businesses: { stage: 'new', name: '413 (test)' } } }],
    ['one bounce', 200, { out: [...on(9, ago(2)), ...on(1, ago(1), bounce)] }],
    ['two bounces', 409, { out: [...on(9, ago(3)), ...on(2, ago(1), bounce)] }, /paused\. 2 of your last 11/],
    ['two bounces, looked into', 200, { out: [...on(9, ago(3)), ...on(2, ago(1), bounce)], bouncesSeen: 2 }],
    ['old bounces', 200, { out: [...on(2, ago(40), bounce), ...on(20, ago(2))] }],
  ];
  for (const [name, status, o, why] of cases) {
    const { log, res } = await press(o);
    assert.equal(res[0].statusCode, status, name);
    assert.equal(log.sent.length, status === 200 ? 1 : 0, name);
    if (why) assert.match(res[0].body.error, why, name);
  }
});
