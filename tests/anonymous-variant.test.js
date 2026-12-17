/**
 * Verification for the anonymous-guest variant (local only, all mocked).
 * Run: node tests/anonymous-variant.test.js
 *
 * Serves this repo tree directly, with a stateful fake
 * Firebase Auth/DB and a stub room transport. No real accounts, no
 * production writes. Proves: gate offers Google + guest, guest
 * create/join binds sid=anonymous uid with typed name, guest records
 * no stats/profile/leaderboard, Google flow unchanged (profile sync +
 * exactly-once stats), upgrade = sign-out-anonymous-first and the
 * bridge leaves the guest seat, leaderboard guest state.
 */
'use strict';
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('/home/hatch/workspace/gamiez-firebase-migration/test/node_modules/puppeteer-core');

const EXE = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const ROOT = path.join(__dirname, '..');
const PORT = 8811;
const BASE = 'http://127.0.0.1:' + PORT;
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };

let passed = 0;
function check(name, ok, evidence) {
  if (!ok) throw new Error('FAIL ' + name + ' :: ' + String(evidence || ''));
  passed++;
  console.log('  ✓ ' + name + (evidence ? ' :: ' + String(evidence).slice(0, 160) : ''));
}

/* Pure-logic checks (Node) */
const Auth = require('../js/gamiez-auth.js');
const P = Auth._pure;
check('isAnonymousUser: isAnonymous flag', P.isAnonymousUser({ uid: 'a', isAnonymous: true }) === true);
check('isAnonymousUser: google user is not guest',
  P.isAnonymousUser({ uid: 'g', isAnonymous: false, email: 'x@y.z', providerData: [{ providerId: 'google.com' }] }) === false);
check('isAnonymousUser: null is not guest', P.isAnonymousUser(null) === false);
check('applyResult unchanged (exactly-once core)',
  P.applyResult(null, { gameId: 'eqlib7', roomCode: 'AB12', matchKey: 'm1', won: true, now: 1 }).changed === true);

const FAKE = `
window.__GAMIEZ_FIREBASE_OVERRIDE__ = { apiKey:'AIzaFake', authDomain:'x.firebaseapp.com', projectId:'x', appId:'1:1:web:1', databaseURL:'https://x.example' };
window.__log = []; window.__dbWrites = []; window.__store = {};
(function(){
  var listeners = [], guestSeq = 0, current = null;
  function notify(){ listeners.slice().forEach(function(cb){ cb(current); }); }
  function mkUser(uid, name, anon){
    return { uid: uid, displayName: name, photoURL: '', isAnonymous: anon,
      email: anon ? null : 'player@example.com',
      providerData: anon ? [] : [{ providerId: 'google.com' }],
      updateProfile: function(p){ this.displayName = p.displayName; return Promise.resolve(); } };
  }
  // Simulate Firebase's persisted anonymous session across pages.
  try { if (localStorage.getItem('fake-start-guest')) current = mkUser('guest-uid-9', 'زائر', true); } catch (e) {}
  var auth = {
    get currentUser(){ return current; },
    onAuthStateChanged: function(cb){ listeners.push(cb); setTimeout(function(){ cb(current); }, 1); return function(){}; },
    getRedirectResult: function(){ return Promise.resolve({ user: null }); },
    signInAnonymously: function(){
      window.__log.push('signInAnonymously');
      current = mkUser('guest-uid-' + (++guestSeq), '', true); notify();
      return Promise.resolve({ user: current });
    },
    signInWithPopup: function(){
      window.__log.push('signInWithPopup');
      current = mkUser('google-uid-1', 'لاعب جوجل', false); notify();
      return Promise.resolve({ user: current });
    },
    signInWithRedirect: function(){ window.__log.push('signInWithRedirect'); return Promise.resolve(); },
    signOut: function(){
      window.__log.push('signOut:' + (current ? current.uid : 'none'));
      current = null; notify(); return Promise.resolve();
    }
  };
  function snapOf(v){ return { val: function(){ return v === undefined ? null : v; },
    numChildren: function(){ return v ? Object.keys(v).length : 0; },
    forEach: function(fn){ Object.keys(v || {}).forEach(function(k){ fn({ key: k, val: function(){ return v[k]; } }); }); } }; }
  function ref(p){
    p = p || '';
    return {
      transaction: function(fn){
        window.__dbWrites.push('tx:' + p);
        var cur = window.__store[p] === undefined ? null : JSON.parse(JSON.stringify(window.__store[p]));
        var next = fn(cur);
        if (next === undefined) return Promise.resolve({ committed: false, snapshot: snapOf(window.__store[p]) });
        window.__store[p] = next;
        return Promise.resolve({ committed: true, snapshot: snapOf(next) });
      },
      update: function(obj){
        Object.keys(obj).forEach(function(k){ window.__dbWrites.push('update:' + (p ? p + '/' : '') + k); window.__store[(p ? p + '/' : '') + k] = obj[k]; });
        return Promise.resolve();
      },
      set: function(v){ window.__dbWrites.push('set:' + p); window.__store[p] = v; return Promise.resolve(); },
      once: function(){ window.__dbWrites.push('once:' + p); return Promise.resolve(snapOf(window.__store[p])); },
      on: function(ev, cb){ window.__dbWrites.push('on:' + p); setTimeout(function(){ cb(snapOf(window.__store[p])); }, 1); },
      off: function(){},
      orderByChild: function(){ return this; },
      limitToLast: function(){ return this; },
      startAt: function(){ return { once: function(){ return Promise.resolve(snapOf({})); } }; }
    };
  }
  window.firebase = {
    apps: [{}], initializeApp: function(){},
    auth: function(){ return auth; },
    database: function(){ return { ref: ref }; }
  };
  window.firebase.auth.GoogleAuthProvider = function(){};
  window.firebase.database.ServerValue = { TIMESTAMP: { '.sv': 'timestamp' } };

  /* Stub room transport for the bridge (engine itself is uid-agnostic) */
  window.__roomLog = [];
  window.GamiezHelpers = {
    sanitizeRoomCode: function(c){ return String(c || '').toUpperCase(); },
    buildTimerState: function(o){ return o; }
  };
  window.GamiezFirebase = {
    init: function(){ return Promise.resolve({ sid: 'local-sid' }); },
    refreshAuthIdentity: function(){ return window.GamiezAuth && window.GamiezAuth.uid(); },
    onReconnect: function(){}, isConnected: function(){ return true; },
    isPlayerOnline: function(){ return true; },
    evaluatePlayersPresence: function(p){ return { players: p || {} }; },
    serverNow: function(){ return Date.now(); },
    serverTimestamp: function(){ return Date.now(); },
    getEstimatedServerNowMs: function(){ return Date.now(); },
    computeRemainingTimer: function(){ return { remainingMs: 0 }; },
    setPhaseTimer: function(){ return Promise.resolve(); },
    clearActiveSession: function(){}, saveActiveSession: function(){},
    rejoinRoom: function(opts){ window.__roomLog.push('rejoin:' + opts.roomCode + ':' + opts.playerName);
      return Promise.resolve({ roomCode: opts.roomCode, meta: { hostSessionId: 'someone-else', phase: 'lobby', round: 0 }, isRejoin: true }); },
    loadActiveSession: function(){ try { return JSON.parse(localStorage.getItem('fake-saved-session') || 'null'); } catch (e) { return null; } },
    UI: { mountTopBar: function(){}, toast: function(m){ window.__roomLog.push('toast:' + m); },
          setOnLeave: function(){}, setRoomCode: function(){},
          showRejoinToast: function(){ return { close: function(){} }; } },
    RoomRepo: {
      createRoom: function(opts){ window.__roomLog.push('create:' + opts.hostName); return Promise.resolve({ roomCode: 'AB12' }); },
      joinRoom: function(opts){ window.__roomLog.push('join:' + opts.roomCode + ':' + opts.playerName);
        return Promise.resolve({ roomCode: opts.roomCode, meta: { hostSessionId: 'someone-else', phase: 'lobby', round: 0 }, isRejoin: false }); },
      subscribeRoom: function(code, sid, h){
        setTimeout(function(){
          h.onMeta({ hostSessionId: window.__hostSid || sid, phase: 'lobby', round: 0 });
          h.onPlayers({});
          h.onPublicState({ matchResult: { matchKey: 'm1', participants: [sid], winners: [sid] } });
        }, 5);
        return { unsubscribe: function(){} };
      },
      subscribeHostActions: function(){ return { unsubscribe: function(){} }; },
      commitHostBundle: function(){ return Promise.resolve(); },
      submitAction: function(){ return Promise.resolve(); },
      leaveRoom: function(code, sid){ window.__roomLog.push('leave:' + code + ':' + sid); return Promise.resolve(); },
      readMeta: function(){ try { return Promise.resolve(JSON.parse(localStorage.getItem('fake-meta') || 'null')); } catch (e) { return Promise.resolve(null); } },
      readHostState: function(){ return Promise.resolve(null); },
      attemptHostFailover: function(code, sid){ window.__roomLog.push('failover-attempt:' + sid);
        return Promise.resolve(window.__failoverPromote ? { promoted: true, hostState: { restored: true } } : { tookOver: false }); }
    }
  };
})();
`;

const TEST_PAGE = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<link rel="stylesheet" href="css/gamiez-auth.css"></head><body>
<span data-gz-auth-control class="gz-auth-control"></span>
<input id="playerName" value="ضيفنا العزيز">
<script src="js/firebase-config.js"></script>
<script src="js/gamiez-auth.js"></script>
<script src="js/game-room-bridge.js"></script>
<script>
  window.__bridge = window.GamiezRoomBridge.create({
    gameType: 'eqlib7', gameTitle: 'اقلب ٧',
    createInitialState: function(sid, name){ return { sid: sid, name: name }; },
    buildBundle: function(){ return { publicState: { ready: true }, metaPatch: { phase: 'lobby', round: 0 } }; },
    handleAction: function(){ return true; },
    restoreState: function(hs){ return hs; },
    onSnapshot: function(){}
  });
</script></body></html>`;

async function main() {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/__test.html') { res.writeHead(200, { 'Content-Type': mime['.html'] }); return res.end(TEST_PAGE); }
    const rel = p === '/' ? 'index.html' : p.slice(1);
    for (const dir of [ROOT]) {
      const f = path.join(dir, rel);
      if (f.startsWith(dir) && fs.existsSync(f) && !fs.statSync(f).isDirectory()) {
        res.writeHead(200, { 'Content-Type': mime[path.extname(f)] || 'application/octet-stream' });
        return fs.createReadStream(f).pipe(res);
      }
    }
    res.writeHead(404); res.end('nf');
  });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const browser = await puppeteer.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function newPage() {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    page.__errs = [];
    page.on('pageerror', (e) => page.__errs.push(String(e).slice(0, 200)));
    await page.evaluateOnNewDocument(FAKE);
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const u = req.url();
      if (u.startsWith(BASE)) return req.continue().catch(() => {});
      return req.respond({ status: 200, contentType: u.includes('fonts.g') ? 'text/css' : 'application/javascript', body: '' }).catch(() => {});
    });
    return page;
  }

  /* ── bridge flow: guest create → no stats → upgrade → google stats ── */
  let page = await newPage();
  await page.goto(BASE + '/__test.html', { waitUntil: 'load', timeout: 30000 });
  await sleep(300);
  check('signed-out control offers sign-in', await page.evaluate(() =>
    document.querySelector('[data-gz-auth-control]').innerText.includes('تسجيل الدخول')));

  // Start createRoom; gate must appear with BOTH options.
  await page.evaluate(() => { window.__createP = window.__bridge.createRoom({ playerName: 'ضيفنا العزيز' }); });
  await sleep(300);
  let gateTxt = await page.evaluate(() => document.getElementById('gz-auth-gate').innerText);
  check('gate offers Google option', gateTxt.includes('تسجيل الدخول بجوجل'), gateTxt.replace(/\n/g, ' | '));
  check('gate offers guest option', gateTxt.includes('العب كضيف'));
  check('gate explains guest = no saved results', gateTxt.includes('النتائج مش بتتحفظ'));

  await page.evaluate(() => document.querySelector('[data-provider="guest"]').click());
  let created = await page.evaluate(() => window.__createP.then((r) => r.roomCode));
  await sleep(400); // snapshot with matchResult fires
  let st = await page.evaluate(() => ({
    isGuest: window.GamiezAuth.isGuest(), uid: window.GamiezAuth.uid(),
    sid: window.__bridge.getSid(), room: window.__bridge.getRoomCode(),
    name: window.GamiezAuth.displayName(),
    control: document.querySelector('[data-gz-auth-control]').innerText,
    writes: window.__dbWrites.slice(), roomLog: window.__roomLog.slice(),
    log: window.__log.slice()
  }));
  check('guest created room', created === 'AB12' && st.room === 'AB12');
  check('guest identity binds to anonymous uid', st.isGuest && st.uid === 'guest-uid-1' && st.sid === 'guest-uid-1', JSON.stringify(st));
  check('guest typed name adopted', st.name === 'ضيفنا العزيز' && st.roomLog.includes('create:ضيفنا العزيز'));
  check('nav shows guest name + ضيف badge + upgrade', st.control.includes('ضيفنا العزيز') && st.control.includes('ضيف') && st.control.includes('سجّل بجوجل'), st.control);
  check('guest recorded NO stats/profile/leaderboard writes',
    !st.writes.some((w) => /users\/|leaderboard\//.test(w)), st.writes.join(','));
  let guestRecord = await page.evaluate(() =>
    window.GamiezAuth.recordResult({ gameId: 'eqlib7', roomCode: 'AB12', matchKey: 'm1', won: true }));
  check('recordResult refuses guests explicitly', guestRecord.recorded === false && guestRecord.guest === true);
  let lbGuest = await page.evaluate(() => new Promise((resolve) => {
    window.GamiezAuth.watchLeaderboard('overall', (r) => resolve(r.error));
  }));
  check('watchLeaderboard refuses guests without querying', lbGuest === 'guest');

  // Upgrade from nav: sign-out anonymous FIRST, then Google; seat left.
  await page.evaluate(() => document.querySelector('[data-gz-upgrade]').click());
  await sleep(500);
  st = await page.evaluate(() => ({
    isGuest: window.GamiezAuth.isGuest(), isGoogle: window.GamiezAuth.isGoogleUser(),
    uid: window.GamiezAuth.uid(), room: window.__bridge.getRoomCode(),
    control: document.querySelector('[data-gz-auth-control]').innerText,
    writes: window.__dbWrites.slice(), roomLog: window.__roomLog.slice(), log: window.__log.slice()
  }));
  const iOut = st.log.indexOf('signOut:guest-uid-1');
  const iPopup = st.log.indexOf('signInWithPopup');
  check('upgrade signs out anonymous before Google popup', iOut !== -1 && iPopup > iOut, st.log.join(','));
  check('upgrade leaves the guest seat (not carried over)',
    st.room === '' && st.roomLog.includes('leave:AB12:guest-uid-1'), st.roomLog.join(','));
  check('now Google user with profile sync', st.isGoogle && !st.isGuest &&
    st.writes.includes('tx:users/google-uid-1/profile'), st.writes.join(','));
  check('nav shows Google name, no guest badge', st.control.includes('لاعب جوجل') && !st.control.includes('سجّل بجوجل'));

  // Google create + match end → stats exactly once (unchanged behavior).
  await page.evaluate(() => window.__bridge.createRoom({ playerName: 'لاعب جوجل' }));
  await sleep(500);
  st = await page.evaluate(() => ({
    sid: window.__bridge.getSid(), writes: window.__dbWrites.slice(),
    totals: (window.__store['users/google-uid-1'] || {}).totals || null
  }));
  check('google sid binds to google uid', st.sid === 'google-uid-1');
  check('google stats recorded once at match end',
    st.totals && st.totals.played === 1 && st.totals.wins === 1 &&
    st.writes.some((w) => w === 'update:leaderboard/overall/google-uid-1'), JSON.stringify(st));
  let again = await page.evaluate(() =>
    window.GamiezAuth.recordResult({ gameId: 'eqlib7', roomCode: 'AB12', matchKey: 'm1', won: true }));
  check('google exactly-once still holds on re-emit', again.recorded === false);

  // Sign out, then JOIN as guest through the gate.
  await page.evaluate(() => window.__bridge.leaveRoom({ skipConfirm: true }).then(() => window.GamiezAuth.signOut()));
  await sleep(200);
  await page.evaluate(() => {
    window.__hostSid = 'someone-else';
    window.__joinP = window.__bridge.joinRoom({ roomCode: 'XY99', playerName: 'ضيفنا العزيز' });
  });
  await sleep(300);
  await page.evaluate(() => document.querySelector('[data-provider="guest"]').click());
  let joined = await page.evaluate(() => window.__joinP.then((r) => r.roomCode));
  await sleep(300);
  st = await page.evaluate(() => ({
    isGuest: window.GamiezAuth.isGuest(), sid: window.__bridge.getSid(),
    roomLog: window.__roomLog.slice()
  }));
  check('guest joins room via gate (new anonymous uid)',
    joined === 'XY99' && st.isGuest && st.sid === 'guest-uid-2' &&
    st.roomLog.includes('join:XY99:ضيفنا العزيز'), JSON.stringify(st));
  check('no page errors in bridge flow', page.__errs.length === 0, page.__errs.join(' | '));

  /* ── guest host failover: guest non-host promoted when host drops ── */
  await page.evaluate(() => { window.__failoverPromote = true; });
  await sleep(3200); // failover timer ticks every 2500ms
  st = await page.evaluate(() => ({
    isHost: window.__bridge.isHost(), sid: window.__bridge.getSid(),
    roomLog: window.__roomLog.slice()
  }));
  check('guest promoted to host via failover (sid = anon uid)',
    st.isHost === true && st.sid === 'guest-uid-2' &&
    st.roomLog.includes('failover-attempt:guest-uid-2'), JSON.stringify(st));
  check('no page errors in failover flow', page.__errs.length === 0, page.__errs.join(' | '));
  await page.close();

  /* ── refresh rejoin: persisted anonymous session, same uid, same seat ── */
  page = await newPage();
  await page.goto(BASE + '/__test.html', { waitUntil: 'load', timeout: 30000 });
  await page.evaluate(() => {
    localStorage.setItem('fake-start-guest', '1');
    localStorage.setItem('fake-saved-session', JSON.stringify({ roomCode: 'XY99', playerName: 'زائر' }));
    localStorage.setItem('fake-meta', JSON.stringify({ gameType: 'eqlib7', hostSessionId: 'someone-else', phase: 'lobby', round: 0 }));
  });
  await page.reload({ waitUntil: 'load' }); // simulated refresh
  await sleep(300);
  let rejoined = await page.evaluate(() => window.__bridge.tryAutoRejoin());
  await sleep(300);
  st = await page.evaluate(() => ({
    isGuest: window.GamiezAuth.isGuest(), uid: window.GamiezAuth.uid(),
    sid: window.__bridge.getSid(), room: window.__bridge.getRoomCode(),
    gate: Boolean(document.getElementById('gz-auth-gate')),
    roomLog: window.__roomLog.slice()
  }));
  check('refresh: persisted guest auto-rejoins same seat, no gate',
    rejoined === true && st.isGuest && st.uid === 'guest-uid-9' &&
    st.sid === 'guest-uid-9' && st.room === 'XY99' && !st.gate, JSON.stringify(st));
  check('no page errors in rejoin flow', page.__errs.length === 0, page.__errs.join(' | '));
  await page.close();

  /* ── hub + leaderboard pages ── */
  page = await newPage();
  await page.goto(BASE + '/index.html', { waitUntil: 'load', timeout: 30000 });
  await sleep(400);
  let txt = await page.evaluate(() => document.body.innerText);
  check('hub hero mentions guest option', txt.includes('العب كضيف'));
  await page.evaluate(() => document.querySelector('[data-gz-signin]').click());
  await sleep(200);
  gateTxt = await page.evaluate(() => document.getElementById('gz-auth-gate').innerText);
  check('hub gate offers both options', gateTxt.includes('تسجيل الدخول بجوجل') && gateTxt.includes('العب كضيف'));
  await page.setViewport({ width: 360, height: 740 });
  await sleep(200);
  await page.screenshot({ path: process.env.GUEST_SHOT_DIR + '/hub-gate-360.png' });
  await page.evaluate(() => document.querySelector('[data-provider="guest"]').click());
  await sleep(300);
  // No typed name on hub → name prompt; fill it.
  let promptVisible = await page.evaluate(() => Boolean(document.getElementById('gz-name-prompt')));
  check('hub guest without a name gets name prompt', promptVisible);
  await page.evaluate(() => {
    document.getElementById('gz-name-input').value = 'زائر';
    document.getElementById('gz-name-save').click();
  });
  await sleep(200);
  txt = await page.evaluate(() => document.querySelector('[data-gz-auth-control]').textContent);
  // 360px: current CSS hides .gz-auth-name (initials + ضيف badge visible);
  // the name span must still carry the guest name in the DOM.
  check('hub nav shows guest name + badge', txt.includes('زائر') && txt.includes('ضيف'), txt);
  await page.screenshot({ path: process.env.GUEST_SHOT_DIR + '/hub-guest-badge-360.png' });

  await page.evaluate(() => localStorage.setItem('fake-start-guest', '1'));
  await page.goto(BASE + '/leaderboard.html', { waitUntil: 'load', timeout: 30000 });
  await sleep(500);
  txt = await page.evaluate(() => document.body.innerText);
  check('leaderboard guest state explains Google-only + upgrade button',
    txt.includes('انت داخل كضيف') && txt.includes('تسجيل الدخول بجوجل'), txt.slice(0, 200));
  check('no page errors on hub/leaderboard', page.__errs.length === 0, page.__errs.join(' | '));
  await page.close();

  await browser.close();
  server.close();
  console.log('\nALL ' + passed + ' CHECKS PASSED');
}

main().catch((e) => { console.error(e); process.exit(1); });
