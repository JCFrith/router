// node --test platform/lib/send.test.js      Checks api/send.js and api/auto-send.js against a pretend database and a pretend Microsoft. Sends nothing.
const test = require('node:test');
const assert = require('node:assert');
Object.assign(process.env, { SUPABASE_URL: 'http://db.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_KEY: 'sb_secret_test', MS_TENANT_ID: 'tenant', MS_CLIENT_ID: 'client' });
const handler = require('../api/send');
const Mail = require('../assets/mail');

const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
// One press of Send. `o` changes the starting data or how Microsoft answers.
async function press(o = {}, times = 1) {
  const e = { id: 7, step: 1, subject: 'Hello', body: 'Hi <b>,\n\nPitch.', sent_on: null, planned_on: '2027-01-05', approved_at: '2027-01-02T10:00:00+00:00', contact_id: 3, ...o.email };
  const c = { id: 3, name: 'Pat', email: 'pat@shop.test', status: 'ok', status_note: null, unsub_token: 'tok', business_id: 1,
    crm_businesses: { stage: 'new', name: 'Shop' }, crm_emails: [{ step: 1, sent_on: null, reply_kind: null }], ...o.contact };
  const log = { sent: [], notes: 0, moved: [] };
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
    if (opt.method === 'POST' && url.includes('on_conflict')) { log.moved.push(...body); return json(o.noMove ? 500 : 201, o.noMove && { message: 'down' }); }
    if (url.includes('planned_on=not.is.null')) return json(200, o.later || []);
    if (url.includes('/crm_contacts?')) return json(200, [c]);
    if (url.includes('crm_notes')) { log.notes++; return json(201, []); }
    if (opt.method === 'PATCH') {
      if (url.includes('sent_on=is.null') && (e.sent_on || o.race || !url.includes('approved_at=eq.2027-01-02T10%3A00%3A00%2B00%3A00'))) return json(200, []);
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

test('dresses the typed signature, and leaves a body without one plain', () => {
  const sign = 'Pat <Lee>\nPresident | Co\n555-0100\npat@co.test\nwww.co.test';
  for (const gap of ['\n', '\n\n']) assert.match(Mail.html('Hi,\n\nRespectfully,' + gap + sign, 'Co', 'tok'),
    /<p[^>]*>Hi,<\/p><p[^>]*><span[^>]*>Respectfully,<\/span><br><b><i[^>]*color:#0071C6">Pat &lt;Lee&gt;<\/i><\/b><br><b[^>]*color:#6B6B6B">President \| Co<\/b><br>555-0100<br><a href="mailto:pat@co\.test">pat@co\.test<\/a><br><a href="https:\/\/www\.co\.test">www\.co\.test<\/a><\/p><p[^>]*><img/);
  for (const body of ['Hi,\n\nThanks,\nPat', 'Respectfully,\n\nPat\nPresident\n\nPS. More.', '']) assert.doesNotMatch(Mail.html(body, 'Co', 'tok'), /<b>/);
});

test('two presses at the same moment send one email', async () => {
  const { log, res } = await press({}, 2);
  assert.equal(log.sent.length, 1);
  assert.deepEqual(res.map(r => r.statusCode).sort(), [200, 409]);
});

test('refuses anything that must not go out', async () => {
  const cases = {
    'not the owner': { role: 'admin' },
    'this email not approved': { email: { approved_at: null } },
    'changed at the last moment': { race: true },
    'person not approved': { contact: { status: 'review' } },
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

test('moves the later dates of that business along, on the server', async () => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  const plan = Mail.wday(Mail.wd(today) - 3), at = n => Mail.wday(Mail.wd(plan) + n);
  const later = [{ contact_id: 3, step: 1, planned_on: plan }, { contact_id: 3, step: 2, planned_on: at(2) }, { contact_id: 4, step: 1, planned_on: at(20) }, { contact_id: 5, step: 1, planned_on: at(-1) }];
  const { res, log } = await press({ email: { planned_on: plan }, later });
  assert.equal(res[0].statusCode, 200);
  assert.deepEqual(log.moved, [{ contact_id: 3, step: 2, planned_on: at(5) }, { contact_id: 4, step: 1, planned_on: at(23) }]);
  const failed = await press({ email: { planned_on: plan }, later, noMove: true });
  assert.equal(failed.res[0].statusCode, 200, 'the email did go out');
  assert.match(failed.res[0].body.late, /did not move/);
});

// One scheduled run over a small pretend database. `list` is the emails, `o` changes settings or how Microsoft answers.
const auto = require('../api/auto-send');
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
const day = n => new Date(Date.parse(TODAY) + n * 864e5).toISOString().slice(0, 10);
const mail = (id, x = {}) => ({ id, contact_id: id, step: 1, subject: 'S' + id, body: 'B' + id, planned_on: TODAY, approved_at: 'A' + id, sent_on: null, reply_kind: null, status: 'ok', stage: 'new', business: 'Shop ' + id, ...x });
async function run(list, o = {}) {
  const out = { sent: [], tokens: [], set: {}, login: o.login === undefined ? 'kept' : o.login };
  const s = { auto_on_at: '2027-01-01', replies_checked_at: new Date().toISOString(), mailing_address: 'Co\nPO Box 1', bounces_seen: 0, ...o.settings };
  const contact = e => ({ id: e.contact_id, name: 'P' + e.contact_id, email: e.contact_id + '@shop.test', status: e.status, unsub_token: 't', business_id: e.contact_id, crm_businesses: { stage: e.stage, name: e.business },
    crm_emails: list.filter(x => x.contact_id === e.contact_id) });
  global.fetch = async (url, opt = {}) => {
    url = String(url);
    if (url.includes('microsoftonline')) {
      out.tokens.push(Object.fromEntries(opt.body));
      return o.token ? json(400, o.token) : json(200, { access_token: 'fresh', refresh_token: 'next' });
    }
    const body = opt.body && JSON.parse(opt.body), id = Number((url.match(/[?&]id=eq\.(\d+)/) || [])[1]);
    if (url.includes('graph.microsoft.com')) {
      if (o.graph) return json(o.graph, { error: { message: 'Access is denied.' } });
      out.sent.push(body.message.subject); return json(202);
    }
    if (url.includes('crm_mail_login')) { if (opt.method === 'PATCH') out.login = body.refresh_token; return json(200, out.login ? [{ refresh_token: out.login }] : []); }
    if (url.includes('crm_settings')) { if (opt.method === 'PATCH') Object.assign(out.set, body); return json(200, [s]); }
    if (url.includes('/crm_contacts?')) return json(200, [contact(list.find(e => e.contact_id === id))]);
    if (url.includes('crm_notes')) return json(201, []);
    if (opt.method === 'PATCH') { const e = list.find(x => x.id === id); if (url.includes('sent_on=is.null') && e.sent_on) return json(200, []); Object.assign(e, body); return json(200, [e]); }
    if (id) return json(200, [list.find(e => e.id === id)]);
    if (url.includes('planned_on=not.is.null')) return json(200, []);
    if (url.includes('sent_on=not.is.null')) return json(200, list.filter(e => e.sent_on).map(e => ({ ...e, crm_contacts: { crm_businesses: { name: e.business } } })));
    for (const part of ['sent_on=is.null', 'approved_at=not.is.null', 'planned_on=lte.' + TODAY, 'crm_contacts.status=eq.ok', 'stage=in.(new,emailed)']) assert.ok(url.includes(part), part);
    return json(200, list.filter(e => !e.sent_on && e.approved_at && e.planned_on <= TODAY && e.status === 'ok' && ['new', 'emailed'].includes(e.stage)));
  };
  const log = console.log; console.log = () => {};
  try { assert.equal((await auto.POST(new Request('http://x.test', { method: 'POST', headers: { 'x-vercel-oidc-token': 'vercel.pass' } }))).status, 200); } finally { console.log = log; }
  return out;
}

test('automatic sending sends what is approved and due, once, and nothing else', async () => {
  const list = [mail(1), mail(2, { approved_at: null }), mail(3, { planned_on: day(1) }), mail(4, { status: 'hold' }), mail(5, { stage: 'soft' }),
    mail(6, { contact_id: 7, sent_on: day(-1) }), mail(7, { step: 2 }), mail(8, { planned_on: day(-3) })];
  const out = await run(list);
  assert.deepEqual(out.sent, ['S1', 'S8'], 'email 7 waits: that person got one yesterday');
  assert.equal(out.set.auto_note, null);
  assert.ok(out.set.auto_ran_at);
  assert.equal(out.login, 'next', 'the newest sign-in is kept');
  assert.equal(out.tokens[0].client_assertion, 'vercel.pass');
  assert.equal(out.tokens[0].refresh_token, 'kept');
  assert.deepEqual((await run(list)).sent, [], 'a second run sends nothing again');
});

test('automatic sending does nothing when it is off', async () => {
  const out = await run([mail(1)], { settings: { auto_on_at: null } });
  assert.deepEqual([out.sent, out.tokens, out.set], [[], [], {}]);
});

test('automatic sending holds everything until the inbox was checked today', async () => {
  for (const replies_checked_at of [null, new Date(Date.now() - 864e5).toISOString()]) {
    const out = await run([mail(1)], { settings: { replies_checked_at } });
    assert.deepEqual(out.sent, []);
    assert.match(out.set.auto_note, /not checked for replies today/);
    assert.ok(!('auto_on_at' in out.set), 'stays on');
  }
});

test('automatic sending keeps to the daily limit', async () => {
  const out = await run(Array.from({ length: 9 }, (_, i) => mail(i + 1)));
  assert.equal(out.sent.length, 5);
  assert.equal(out.set.auto_note, null);
});

test('automatic sending turns itself off when the sign-in ended, and says why', async () => {
  const ended = await run([mail(1)], { token: { error: 'invalid_grant', error_description: 'AADSTS70008: The refresh token has expired.\r\nTrace ID: 1' } });
  assert.deepEqual([ended.sent, ended.set.auto_on_at], [[], null]);
  assert.equal(ended.set.auto_note, 'Microsoft said: AADSTS70008: The refresh token has expired.');
  assert.equal((await run([mail(1)], { login: null })).set.auto_on_at, null);
  const busy = await run([mail(1)], { token: { error: 'temporarily_unavailable' } });
  assert.ok(!('auto_on_at' in busy.set) && busy.set.auto_note, 'a hiccup at Microsoft does not turn it off');
});

test('automatic sending stops at the first thing that breaks', async () => {
  const list = [mail(1), mail(2)], out = await run(list, { graph: 403 });
  assert.match(out.set.auto_note, /Access is denied/);
  assert.deepEqual(list.map(e => e.sent_on), [null, null]);
});
