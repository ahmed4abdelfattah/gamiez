import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const scope = 'https://example.org/gamiez/';
const listeners = {};
let bundle;
let skipped = false;
vm.runInNewContext(readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), {
  self: {registration: {scope}, skipWaiting: async () => { skipped = true; }, addEventListener: (type, handler) => listeners[type] = handler},
  URL, Request, fetch: async () => new Response(),
  caches: {open: async () => ({addAll: requests => { bundle = requests; }})}
});

test('offline bundle only contains existing, credential-free static files within the project', async () => {
  let ready;
  listeners.install({waitUntil: promise => ready = promise});
  await ready;
  assert.ok(skipped, 'new worker must skipWaiting so updates activate immediately');
  const paths = bundle.map(request => request.url.slice(scope.length));
  assert.ok(paths.includes('js/gold-engine.mjs') && paths.includes('js/gold-room.mjs'));
  assert.ok(['marsad.html', 'css/marsad.css', 'js/marsad.js', 'js/marsad-config.js'].every(path => paths.includes(path)));
  assert.ok(!paths.some(path => path.startsWith('functions/') || path === 'firebase.json'));
  for (const request of bundle) {
    assert.ok(request.url.startsWith(scope));
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'error');
    assert.ok(existsSync(new URL('../' + request.url.slice(scope.length), import.meta.url)));
  }
});

test('bypass auth, database, API and non-static requests', () => {
  function intercept(url, options) {
    let handled = false;
    listeners.fetch({request:new Request(new URL(url, scope), options), respondWith: () => handled = true});
    return handled;
  }
  assert.ok(intercept('./'));
  assert.ok(intercept('css/pwa.css'));
  for (const path of ['https://accounts.google.com/', 'https://example.firebaseio.com/rooms.json',
    '/__/auth/handler', 'index.html?code=abc', 'api/profile', '/index.html', 'database.rules.json', 'functions/engine.js', 'firebase.json']) {
    assert.equal(intercept(path), false);
  }
  assert.equal(intercept('index.html', {method:'POST'}), false);
  assert.equal(intercept('index.html', {headers:{Authorization:'example'}}), false);
});

test('Hub footer: version + 8-bit credit',()=>{
 const html=readFileSync('index.html','utf8')
 const sw=readFileSync('sw.js','utf8')
 const v=sw.match(/prefix \+ '(\d+)'/)[1]
 assert.ok(html.includes(`id="appVersion">v${v}<`))
 assert.ok(html.includes('made with ❤️‍🔥 by GamieZ &amp; Min3m'))
 assert.ok(html.includes("'Press Start 2P'"))
})
