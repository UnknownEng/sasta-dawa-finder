// One email with a Personal and a Business account (each app opens its own), and forgot password
// (6-digit email code: 10 minutes, single use, 5 wrong tries, resend limits, signs out other devices).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-dual-'));
process.env.SD_DATA_DIR = DIR;
process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
process.env.ADMIN_PASSWORD = 'admin-pass-dual';
delete process.env.VERCEL;
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;
delete process.env.BREVO_API_KEY;

const { server } = require('../server');
const platform = require('../lib/platform');
const { client, bearer } = require('./_http');

platform._setGoogleVerifier(async (cred) => {
  const [, sub, email, name] = cred.split(':');
  return { iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID, sub, email, name, email_verified: true, exp: String(Math.floor(Date.now() / 1000) + 600) };
});

let port;
const call = client(() => port);
const PW = 'same-pass-123';
const signup = (email, role, password, extra) => call('/api/account?a=signup', { body: Object.assign({ acceptTerms: true, email, name: role + ' person', password: password || PW, role }, extra || {}) });
const login = (email, password, extra) => call('/api/account?a=login', { body: Object.assign({ email, password }, extra || {}) });

test('one email, two accounts; forgot password', async (t) => {
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
  t.after(() => {
    server.close();
    platform._mail._setSender(null);
    fs.rmSync(DIR, { recursive: true, force: true });
  });

  await t.test('Personal + Pharmacy on the same email and password; each app opens its own', async () => {
    const email = 'both@example.com';
    let r = await signup(email, 'patient');
    assert.equal(r.status, 200, r.text);
    const personalId = r.body.user.id;
    r = await signup(email, 'patient');
    assert.equal(r.status, 409, 'only one Personal account per email');
    r = await signup(email, 'pharmacy');
    assert.equal(r.status, 200, 'a Business account can join the Personal one: ' + r.text);
    const bizId = r.body.user.id;
    assert.notEqual(bizId, personalId);
    r = await signup(email, 'clinic');
    assert.equal(r.status, 409, 'only one Business account per email');

    r = await login(email, PW, { app: 'business' });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.id, bizId, 'pharmacies app → pharmacy account');
    assert.equal(r.body.user.role, 'pharmacy');
    r = await login(email, PW, { app: 'customer' });
    assert.equal(r.body.user.id, personalId, 'customer app → Personal account');
    assert.equal(r.body.user.role, 'patient');
    r = await login(email, PW);
    assert.equal(r.status, 200);
    assert.ok(!r.body.token, 'website with no preference: no token yet');
    assert.deepEqual(r.body.choose.map((c) => c.kind).sort(), ['business', 'personal']);
    r = await login(email, PW, { kind: 'personal' });
    assert.equal(r.body.user.id, personalId);
    r = await login(email, 'wrong-pass-999', { app: 'business' });
    assert.equal(r.status, 401);
  });

  await t.test('different passwords: each password opens only its own account', async () => {
    const email = 'twopw@example.com';
    await signup(email, 'patient', 'personal-pass-1');
    await signup(email, 'pharmacy', 'pharmacy-pass-2');
    let r = await login(email, 'personal-pass-1', { app: 'business' });
    assert.equal(r.body.user.role, 'patient', 'only the Personal password matched');
    r = await login(email, 'pharmacy-pass-2', { app: 'customer' });
    assert.equal(r.body.user.role, 'pharmacy');
    r = await login(email, 'pharmacy-pass-2');
    assert.equal(r.body.user.role, 'pharmacy', 'one match: no question asked');
  });

  await t.test('only one kind exists: both apps open it; old single-account emails still work', async () => {
    await signup('solo@example.com', 'pharmacy');
    let r = await login('solo@example.com', PW, { app: 'customer' });
    assert.equal(r.body.user.role, 'pharmacy');
    r = await login('solo@example.com', PW);
    assert.equal(r.body.user.role, 'pharmacy');
  });

  await t.test('deleting one account keeps the other', async () => {
    const email = 'del@example.com';
    const p = (await signup(email, 'patient')).body;
    await signup(email, 'pharmacy');
    let r = await call('/api/account?a=delete-account', { body: { password: PW }, headers: bearer(p.token) });
    assert.equal(r.status, 200, r.text);
    r = await login(email, PW, { app: 'customer' });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.role, 'pharmacy', 'the pharmacy account is still there');
    r = await signup(email, 'patient');
    assert.equal(r.status, 200, 'a new Personal account can be made again');
  });

  await t.test('Personal → business conversion is refused when a business account already exists', async () => {
    const email = 'conv@example.com';
    const p = (await signup(email, 'patient')).body;
    await signup(email, 'pharmacy');
    const r = await call('/api/account?a=become-business', { body: { role: 'pharmacy' }, headers: bearer(p.token) });
    assert.equal(r.status, 409);
  });

  await t.test('Google: each app opens its own account; a business sign-up joins a Personal one', async () => {
    const email = 'g@example.com';
    let r = await call('/api/account?a=google', { body: { credential: 'x:sub-g:' + email + ':Gee', role: 'patient', acceptTerms: true, app: 'customer' } });
    assert.equal(r.status, 200, r.text);
    const personalId = r.body.user.id;
    r = await call('/api/account?a=google', { body: { credential: 'x:sub-g:' + email + ':Gee', app: 'business' } });
    assert.equal(r.body.user.id, personalId, 'no business account yet: the pharmacies app opens the Personal one');
    r = await call('/api/account?a=google', { body: { credential: 'x:sub-g:' + email + ':Gee', role: 'pharmacy', acceptTerms: true, app: 'business' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.user.role, 'pharmacy');
    const bizId = r.body.user.id;
    assert.notEqual(bizId, personalId);
    r = await call('/api/account?a=google', { body: { credential: 'x:sub-g:' + email + ':Gee', app: 'customer' } });
    assert.equal(r.body.user.id, personalId);
    r = await call('/api/account?a=google', { body: { credential: 'x:sub-g:' + email + ':Gee' } });
    assert.ok(r.body.choose && r.body.choose.length === 2, 'website asks which one');
  });

  await t.test('forgot password is off without an email service, and says so', async () => {
    const r = await call('/api/account?a=forgot', { body: { email: 'both@example.com' } });
    assert.equal(r.status, 503);
    assert.match(r.body.error, /WhatsApp/);
  });

  const sent = [];
  platform._mail._setSender(async (m) => {
    sent.push(m);
    return true;
  });
  const lastCode = () => (sent[sent.length - 1].text.match(/\b(\d{6})\b/) || [])[1];

  await t.test('forgot: same answer for unknown emails, no email sent', async () => {
    const r = await call('/api/account?a=forgot', { body: { email: 'nobody@example.com' } });
    assert.equal(r.status, 200);
    assert.equal(sent.length, 0);
    const k = await call('/api/account?a=forgot', { body: { email: 'not-an-email' } });
    assert.equal(k.status, 400);
  });

  await t.test('forgot → code → new password; old password and old sessions stop working', async () => {
    const email = 'reset@example.com';
    const p = (await signup(email, 'patient', 'old-pass-111')).body;
    const b = (await signup(email, 'pharmacy', 'old-pass-111')).body;
    let r = await call('/api/account?a=forgot', { body: { email } });
    assert.equal(r.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, email);
    const code = lastCode();
    assert.match(code, /^\d{6}$/);
    assert.match(sent[0].subject, new RegExp(code));
    r = await call('/api/account?a=reset-password', { body: { email, code, password: 'short' } });
    assert.equal(r.status, 400, 'weak password refused');
    r = await call('/api/account?a=reset-password', { body: { email, code, password: 'new-pass-222', app: 'business' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.user.id, b.user.id, 'the pharmacies app gets the pharmacy account back');
    assert.equal(r.body.reset, 1, 'only the account asked for');
    r = await call('/api/account?a=reset-password', { body: { email, code, password: 'again-pass-333' } });
    assert.equal(r.status, 400, 'a code works once');
    r = await login(email, 'new-pass-222', { app: 'business' });
    assert.equal(r.body.user.id, b.user.id);
    r = await login(email, 'old-pass-111', { app: 'customer' });
    assert.equal(r.body.user.id, p.user.id, 'the Personal account keeps its password');
    r = await call('/api/account?a=me', { headers: bearer(b.token) });
    assert.equal(r.status, 401, 'old pharmacy session signed out');
  });

  await t.test('wrong codes: 5 tries then the code is cancelled', async () => {
    const email = 'tries@example.com';
    await signup(email, 'patient', 'pass-tries-1');
    await call('/api/account?a=forgot', { body: { email } });
    const code = lastCode();
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 1; i <= 4; i++) {
      const r = await call('/api/account?a=reset-password', { body: { email, code: wrong, password: 'new-pass-444' } });
      assert.equal(r.status, 400);
      assert.match(r.body.error, new RegExp(5 - i + ' tries left'));
    }
    let r = await call('/api/account?a=reset-password', { body: { email, code: wrong, password: 'new-pass-444' } });
    assert.match(r.body.error, /cancelled/);
    r = await call('/api/account?a=reset-password', { body: { email, code, password: 'new-pass-444' } });
    assert.equal(r.status, 400, 'even the right code is dead now');
  });

  await t.test('codes expire after 10 minutes', async () => {
    const email = 'expire@example.com';
    await signup(email, 'patient', 'pass-exp-1');
    await call('/api/account?a=forgot', { body: { email } });
    const code = lastCode();
    const store = require('../lib/store');
    const crypto = require('crypto');
    const key = 'resets/' + crypto.createHash('sha256').update(email).digest('hex') + '.json';
    const rec = await store.get(key);
    rec.exp = Date.now() - 1;
    await store.put(key, rec);
    const r = await call('/api/account?a=reset-password', { body: { email, code, password: 'new-pass-555' } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /expired/);
  });

  await t.test('resend limits: 1 minute apart, 3 per hour', async () => {
    const email = 'limit@example.com';
    await signup(email, 'patient', 'pass-lim-1');
    let r = await call('/api/account?a=forgot', { body: { email } });
    assert.equal(r.status, 200);
    r = await call('/api/account?a=forgot', { body: { email } });
    assert.equal(r.status, 429, 'too soon');
    const store = require('../lib/store');
    const crypto = require('crypto');
    const key = 'resets/' + crypto.createHash('sha256').update(email).digest('hex') + '.json';
    const rec = await store.get(key);
    rec.sends = [Date.now() - 5 * 60e3, Date.now() - 4 * 60e3, Date.now() - 3 * 60e3];
    await store.put(key, rec);
    r = await call('/api/account?a=forgot', { body: { email } });
    assert.equal(r.status, 429);
    assert.match(r.body.error, /hour/);
  });

  await t.test('the code is never stored in plain text', async () => {
    const email = 'plain@example.com';
    await signup(email, 'patient', 'pass-plain-1');
    await call('/api/account?a=forgot', { body: { email } });
    const code = lastCode();
    const store = require('../lib/store');
    const crypto = require('crypto');
    const rec = await store.get('resets/' + crypto.createHash('sha256').update(email).digest('hex') + '.json');
    assert.ok(rec.codeHash && !JSON.stringify(rec).includes(code));
  });
  await t.test('admin finds any account by email (both accounts), and sees the true total', async () => {
    let r = await call('/api/admin?a=login', { body: { password: 'admin-pass-dual' }, headers: { 'X-SD-Admin': '1', 'X-Forwarded-For': '10.77.0.1' } });
    assert.equal(r.status, 200, r.text);
    const admin = { Cookie: r.headers['set-cookie'][0].split(';')[0], 'X-SD-Admin': '1' };
    r = await call('/api/admin?a=users', { headers: admin });
    assert.equal(r.status, 200);
    assert.equal(r.body.total, fs.readdirSync(path.join(DIR, 'users')).length, 'total counts every account');
    r = await call('/api/admin?a=users&email=' + encodeURIComponent('BOTH@example.com'), { headers: admin });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.lookup, true);
    assert.deepEqual(r.body.users.map((u) => u.role).sort(), ['patient', 'pharmacy'], 'the Personal and the Pharmacy account');
    assert.ok(r.body.users.every((u) => !('passHash' in u)), 'no password hashes');
    r = await call('/api/admin?a=users&email=nobody-here@example.com', { headers: admin });
    assert.deepEqual(r.body.users, []);
    r = await call('/api/admin?a=users&email=both@example.com', { headers: { 'X-SD-Admin': '1' } });
    assert.equal(r.status, 401, 'needs the admin sign-in');
  });
});
