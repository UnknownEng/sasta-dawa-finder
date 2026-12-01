// Android apps ask for an update: the website reports the newest build (version.json next to the
// APKs on the GitHub release) and js/native.js offers it when the installed build is older.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JSDOM } = require('jsdom');
const { root } = require('./helpers/fixture');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-update-'));
process.env.SD_DATA_DIR = DIR;
delete process.env.VERCEL;
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;

const { server } = require('../server');
const platform = require('../lib/platform');
const { client } = require('./_http');

const RELEASE = 'https://github.com/UnknownEng/sasta-dawa-finder/releases/download/android/';
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0));

// ---------------------------------------------------------------------------
// Website: /api/places?a=app-version
// ---------------------------------------------------------------------------
test('app-version: newest build from the release, cached, open to the apps', async (t) => {
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const call = client(() => port);
  t.after(() => {
    server.close();
    platform._setVersionFetcher(null);
    fs.rmSync(DIR, { recursive: true, force: true });
  });

  await t.test('reports the build and both APK links', async () => {
    let fetched = 0;
    platform._setVersionFetcher(async () => {
      fetched++;
      return { build: 42, version: '1.0.0', commit: 'abc', publishedAt: '2026-12-01T12:00:00Z' };
    });
    let r = await call('/api/places?a=app-version', { headers: { Origin: 'https://localhost' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.build, 42);
    assert.equal(r.body.version, '1.0.0');
    assert.equal(r.body.apps.customer.url, RELEASE + 'SastaDawa.apk');
    assert.equal(r.body.apps.business.url, RELEASE + 'SastaDawa-Pharmacies.apk');
    assert.equal(r.headers['access-control-allow-origin'], '*', 'the app (https://localhost) may read it');
    assert.match(r.headers['cache-control'], /max-age=300/);
    r = await call('/api/places?a=app-version');
    assert.equal(r.body.build, 42);
    // Vercel's CDN may hand the app a copy cached from a request without Origin: it must still be readable.
    assert.equal(r.headers['access-control-allow-origin'], '*', 'a copy cached from a request without Origin works for the app too');
    assert.equal(fetched, 1, 'GitHub is asked once, then the answer is cached');
  });

  await t.test('no usable version file: 503, the app stays quiet', async () => {
    platform._setVersionFetcher(async () => ({ version: '1.0.0' }));
    let r = await call('/api/places?a=app-version');
    assert.equal(r.status, 503);
    platform._setVersionFetcher(async () => { throw new Error('GitHub down'); });
    r = await call('/api/places?a=app-version');
    assert.equal(r.status, 503);
  });

  await t.test('GitHub down after a good answer: the last good answer is kept', async () => {
    platform._setVersionFetcher(async () => ({ build: 50 }));
    let r = await call('/api/places?a=app-version');
    assert.equal(r.body.build, 50);
    // Swap in a failing fetcher without clearing the cache, and let the cache expire.
    const realNow = Date.now;
    Date.now = () => realNow() + 11 * 60 * 1000;
    try {
      platform._setVersionFetcherKeepCache(async () => { throw new Error('GitHub down'); });
      r = await call('/api/places?a=app-version');
      assert.equal(r.status, 200);
      assert.equal(r.body.build, 50);
    } finally {
      Date.now = realNow;
    }
  });
});

// ---------------------------------------------------------------------------
// App: js/native.js
// ---------------------------------------------------------------------------
/** native.js on a bundled page with a fake Capacitor. installed = the APK's build number. */
function bootApp({ app = 'customer', installed = 40, latest = 41, platformName = 'android', lang, versionStatus = 200, online = true } = {}) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="sd-app" content="${app}"><meta name="sd-pages" content="index,account"></head><body><main id="app"></main></body></html>`;
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://localhost/' + (app === 'business' ? 'account.html' : 'index.html') });
  const w = dom.window;
  const calls = { browser: [], listeners: {}, fetch: [] };
  w.scrollTo = () => {};
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  Object.defineProperty(w.navigator, 'onLine', { configurable: true, get: () => online });
  if (lang) w.localStorage.setItem('sd_lang', lang);
  w.fetch = async (u) => {
    calls.fetch.push(String(u));
    if (String(u).includes('a=app-version')) {
      return { ok: versionStatus === 200, status: versionStatus, json: async () => ({ build: latest, version: '1.0.0', apps: { customer: { url: RELEASE + 'SastaDawa.apk' }, business: { url: RELEASE + 'SastaDawa-Pharmacies.apk' } } }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  w.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => platformName,
    Plugins: {
      Browser: { open: async (x) => { calls.browser.push(x.url); } },
      App: {
        addListener: (ev, fn) => { calls.listeners[ev] = fn; },
        exitApp: () => {},
        getInfo: async () => ({ version: '1.0.0', build: String(installed) }),
      },
      StatusBar: { setStyle: async () => {}, setBackgroundColor: async () => {} },
    },
  };
  w.eval(fs.readFileSync(path.join(root, 'js/native.js'), 'utf8'));
  return { w, d: w.document, calls, close: () => w.close() };
}
const dialog = (d) => d.getElementById('sd-update');
const buttons = (d) => [...dialog(d).querySelectorAll('button')].map((b) => b.textContent);

test('app: a newer build shows the update dialog; Update downloads this app\'s APK', async () => {
  const { d, w, calls, close } = bootApp({ installed: 40, latest: 41 });
  try {
    const r = await w.SDNative.checkForUpdate({ force: true });
    assert.equal(r.update, true);
    assert.ok(dialog(d), 'dialog shown');
    assert.equal(dialog(d).getAttribute('role'), 'dialog');
    assert.match(d.getElementById('sd-update-title').textContent, /New version available/);
    assert.match(dialog(d).textContent, /Sasta Dawa is ready/);
    assert.deepEqual(buttons(d), ['Update now', 'Later']);
    dialog(d).querySelector('.btn-primary').click();
    await tick();
    assert.deepEqual(calls.browser, [RELEASE + 'SastaDawa.apk'], 'the customer APK opens in the browser');
    assert.match(dialog(d).textContent, /tap Update/, 'then the install steps');
    assert.deepEqual(buttons(d), ['Close']);
    dialog(d).querySelector('button').click();
    assert.equal(dialog(d), null);
  } finally {
    close();
  }
});

test('app: the pharmacies app downloads the pharmacies APK', async () => {
  const { d, w, calls, close } = bootApp({ app: 'business', installed: 40, latest: 45 });
  try {
    await w.SDNative.checkForUpdate({ force: true });
    assert.match(dialog(d).textContent, /Sasta Dawa for Pharmacies/);
    dialog(d).querySelector('.btn-primary').click();
    await tick();
    assert.deepEqual(calls.browser, [RELEASE + 'SastaDawa-Pharmacies.apk']);
  } finally {
    close();
  }
});

test('app: up to date, older on the server, offline, website error or iPhone: no dialog', async () => {
  for (const o of [{ installed: 41, latest: 41 }, { installed: 45, latest: 41 }, { online: false }, { versionStatus: 503 }, { platformName: 'ios' }]) {
    const { d, w, close } = bootApp(o);
    try {
      await w.SDNative.checkForUpdate({ force: true });
      assert.equal(dialog(d), null, JSON.stringify(o));
    } finally {
      close();
    }
  }
});

test('app: Later waits a day for that build; a newer build or the next day asks again', async () => {
  const { d, w, close } = bootApp({ installed: 40, latest: 41 });
  try {
    await w.SDNative.checkForUpdate({ force: true });
    [...dialog(d).querySelectorAll('button')].find((b) => b.textContent === 'Later').click();
    assert.equal(dialog(d), null);
    const st = JSON.parse(w.localStorage.getItem('sd_update'));
    assert.equal(st.laterBuild, 41);
    // Next launch soon after: no check at all (6-hour gap), then a check that respects "Later".
    let r = await w.SDNative.checkForUpdate();
    assert.equal(r.checked, false, 'at most one look every 6 hours');
    st.checkedAt = Date.now() - 7 * 3600 * 1000;
    w.localStorage.setItem('sd_update', JSON.stringify(st));
    r = await w.SDNative.checkForUpdate();
    assert.equal(r.snoozed, true);
    assert.equal(dialog(d), null);
    // The next day it asks again.
    st.checkedAt = Date.now() - 7 * 3600 * 1000;
    st.laterAt = Date.now() - 25 * 3600 * 1000;
    w.localStorage.setItem('sd_update', JSON.stringify(st));
    r = await w.SDNative.checkForUpdate();
    assert.equal(r.update, true);
    assert.ok(dialog(d));
  } finally {
    close();
  }
});

test('app: the Android back button closes the dialog as Later', async () => {
  const { d, w, calls, close } = bootApp({ installed: 40, latest: 41 });
  try {
    await w.SDNative.checkForUpdate({ force: true });
    assert.ok(dialog(d));
    calls.listeners.backButton();
    assert.equal(dialog(d), null);
    assert.equal(JSON.parse(w.localStorage.getItem('sd_update')).laterBuild, 41);
  } finally {
    close();
  }
});

test('app: Urdu users get the dialog in Urdu, right to left', async () => {
  const { d, w, close } = bootApp({ installed: 40, latest: 41, lang: 'ur' });
  try {
    await w.SDNative.checkForUpdate({ force: true });
    assert.equal(dialog(d).getAttribute('dir'), 'rtl');
    assert.match(d.getElementById('sd-update-title').textContent, /نیا ورژن/);
    assert.deepEqual(buttons(d), ['ابھی اپڈیٹ کریں', 'بعد میں']);
  } finally {
    close();
  }
});

test('app: checks by itself a few seconds after opening and when coming back to the app', async () => {
  const { calls, close } = bootApp({ installed: 40, latest: 41 });
  try {
    assert.equal(typeof calls.listeners.resume, 'function', 'listens for the app coming back');
    await tick(3200);
    assert.ok(calls.fetch.some((u) => u === 'https://sasta-dawa-finder.vercel.app/api/places?a=app-version'), 'asked the website');
  } finally {
    close();
  }
});

const WORKFLOW = fs.readFileSync(path.join(root, '.github/workflows/mobile-apps.yml'), 'utf8');
test('release build publishes version.json after the APKs', { skip: !WORKFLOW.includes('version.json') && 'workflow change waits for a GitHub login with the workflow permission' }, () => {
  const wf = WORKFLOW;
  const apks = wf.indexOf('gh release upload android SastaDawa.apk SastaDawa-Pharmacies.apk');
  const ver = wf.indexOf('gh release upload android version.json');
  assert.ok(apks > 0 && ver > apks, 'version.json uploaded last');
  assert.match(wf, /"build":%s/);
  const gradle = fs.readFileSync(path.join(root, 'android/app/build.gradle'), 'utf8');
  assert.match(gradle, /versionCode\(\(System\.getenv\("SD_VERSION_CODE"\)/, 'the APK build number is the same run number');
});
