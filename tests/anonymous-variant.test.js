/**
 * Verification for the anonymous-guest variant (local only, all mocked).
 * Run: node tests/anonymous-variant.test.js
 *
 * Serves this repo tree directly, with a stateful fake
 * Firebase Auth/DB and a stub room transport. No real accounts, no
 * production writes. Proves: gate offers Google + guest, guest
 * create/join binds sid=anonymous uid with typed name, guest records
 * stats/profile/leaderboard recorded, Google flow unchanged (profile sync +
 * exactly-once stats), upgrade = sign-out-anonymous-first and the
 * bridge leaves the guest seat, leaderboard loads for guests.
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
const uuidA = P.generateUuid(), uuidB = P.generateUuid();
check('generateUuid: valid v4 format', P.isUuid(uuidA) && uuidA.length === 36, uuidA);
check('generateUuid: unique per call', uuidA !== uuidB);
check('isUuid rejects junk', !P.isUuid('') && !P.isUuid('not-a-uuid') &&
  !P.isUuid(uuidA.slice(0, 35)) && !P.isUuid(null));

const FAKE = `
window.__GAMIEZ_FIREBASE_OVERRIDE__ = { apiKey:'AIzaFake', authDomain:'x.firebaseapp.com', projectId:'x', appId:'1:1:web:1', databaseURL:'https://x.example' };
window.__log = []; window.__dbWrites = []; window.__store = {}; window.__confirmResult = true; window.confirm = function(m){ window.__log.push('confirm:' + m.slice(0, 30)); return window.__confirmResult; };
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
    setPersistence: function(p){ window.__log.push('setPersistence:' + p); return Promise.resolve(); },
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
  window.firebase.auth.Auth = { Persistence: { LOCAL: 'local', SESSION: 'session', NONE: 'none' } };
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
          window.__matchSeq = (window.__matchSeq || 0) + 1;
          h.onPublicState({ matchResult: { matchKey: 'm' + window.__matchSeq, participants: [sid], winners: [sid] } });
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
  check('gate explains guest results saved to leaderboard', gateTxt.includes('نتائجك تتحفظ باسمك في لوحة الشرف'));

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
  check('explicit LOCAL persistence set (same guest every visit)',
    st.log.includes('setPersistence:local'), st.log.join(','));
  let guestRec = await page.evaluate(() => JSON.parse(localStorage.getItem('gz-guest-profile') || 'null'));
  check('guest identity saved in browser (uid+name+createdAt)',
    guestRec && guestRec.uid === 'guest-uid-1' && guestRec.name === 'ضيفنا العزيز' && guestRec.createdAt > 0,
    JSON.stringify(guestRec));
  let dev = await page.evaluate(() => ({
    id: window.GamiezAuth.deviceId(),
    again: window.GamiezAuth.deviceId(),
    stored: localStorage.getItem('gz-device-id'),
    cookie: document.cookie,
    chip: document.querySelector('[data-gz-device]'),
    controlHtml: document.querySelector('[data-gz-auth-control]').innerHTML
  }));
  check('device UUID: valid, stable, in localStorage+cookie, chip hidden',
    /^[0-9a-f-]{36}$/.test(dev.id) && dev.id === dev.again &&
    dev.stored === dev.id && dev.cookie.includes('gz-device-id=' + dev.id) &&
    dev.chip === null && !dev.controlHtml.includes(dev.id) &&
    !dev.controlHtml.includes(dev.id.slice(0, 8)) && guestRec.deviceId === dev.id,
    JSON.stringify(dev));
  check('guest typed name adopted', st.name === 'ضيفنا العزيز' && st.roomLog.includes('create:ضيفنا العزيز'));
  check('nav shows guest name + ضيف badge + upgrade', st.control.includes('ضيفنا العزيز') && st.control.includes('ضيف') && st.control.includes('سجّل بجوجل'), st.control);
  check('guest profile synced with chosen name',
    st.writes.includes('tx:users/guest-uid-1/profile'), st.writes.join(','));
  let guestLb = await page.evaluate(() => ({
    entry: window.__store['leaderboard/overall/guest-uid-1'] || null,
    gameEntry: window.__store['leaderboard/eqlib7/guest-uid-1'] || null,
    totals: (window.__store['users/guest-uid-1'] || {}).totals || null,
    profile: window.__store['users/guest-uid-1/profile'] || null
  }));
  check('guest match recorded stats + leaderboard with name',
    guestLb.totals && guestLb.totals.played === 1 && guestLb.totals.wins === 1 &&
    guestLb.entry && guestLb.entry.name === 'ضيفنا العزيز' &&
    guestLb.entry.wins === 1 && guestLb.gameEntry &&
    guestLb.profile && guestLb.profile.provider === 'anonymous' &&
    /^[0-9a-f-]{36}$/.test(guestLb.profile.deviceId || ''),
    JSON.stringify(guestLb));
  let guestRecord = await page.evaluate(() =>
    window.GamiezAuth.recordResult({ gameId: 'eqlib7', roomCode: 'AB12', matchKey: 'm1', won: true }));
  check('guest exactly-once holds on re-emit', guestRecord.recorded === false);
  let lbGuest = await page.evaluate(() => new Promise((resolve) => {
    window.GamiezAuth.watchLeaderboard('overall', (r) => resolve(r.error || 'ok'));
  }));
  check('watchLeaderboard works for guests', lbGuest === 'ok');
  let myEntry = await page.evaluate(() => window.GamiezAuth.myLeaderboardEntry('overall'));
  check('guest own leaderboard entry + rank', myEntry && myEntry.name === 'ضيفنا العزيز' && myEntry.rank === 1, JSON.stringify(myEntry));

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
    window.GamiezAuth.recordResult({ gameId: 'eqlib7', roomCode: 'AB12', matchKey: 'm2', won: true }));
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
  // Returning guest recognized automatically: name + badge, no gate tap.
  await page.evaluate(() => localStorage.setItem('gz-guest-profile',
    JSON.stringify({ uid: 'guest-uid-9', name: 'زائر', createdAt: 1, lastSeenAt: 1 })));
  await page.reload({ waitUntil: 'load' });
  await sleep(400);
  st = await page.evaluate(() => ({
    uid: window.GamiezAuth.uid(), name: window.GamiezAuth.displayName(),
    control: document.querySelector('[data-gz-auth-control]').innerText,
    gate: Boolean(document.getElementById('gz-auth-gate'))
  }));
  check('returning guest auto-recognized (same uid, name, ضيف badge, no gate)',
    st.uid === 'guest-uid-9' && st.name === 'زائر' &&
    st.control.includes('زائر') && st.control.includes('ضيف') && !st.gate,
    JSON.stringify(st));
  // Sign-out warns; cancelling keeps the guest identity.
  await page.evaluate(() => { window.__confirmResult = false; return window.GamiezAuth.signOut(); });
  await sleep(200);
  st = await page.evaluate(() => ({ uid: window.GamiezAuth.uid(),
    rec: localStorage.getItem('gz-guest-profile') }));
  check('guest sign-out cancel keeps identity', st.uid === 'guest-uid-9' && Boolean(st.rec));
  await page.evaluate(() => { window.__confirmResult = true; return window.GamiezAuth.signOut(); });
  await sleep(200);
  st = await page.evaluate(() => ({ uid: window.GamiezAuth.uid(),
    rec: localStorage.getItem('gz-guest-profile') }));
  check('guest sign-out confirmed ends identity + clears local record',
    st.uid === null && st.rec === null, JSON.stringify(st));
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
  check('leaderboard page loads for guest (no Google-only block)',
    !txt.includes('للمسجلين بجوجل بس') &&
    (txt.includes('لسه مفيش نتائج') || txt.includes('جاري تحميل')), txt.slice(0, 200));
  let devAfterNav = await page.evaluate(() => window.GamiezAuth.deviceId());
  await page.reload({ waitUntil: 'load', timeout: 30000 });
  await sleep(400);
  let devAfterReload = await page.evaluate(() => window.GamiezAuth.deviceId());
  check('device UUID stable across navigation + reload',
    /^[0-9a-f-]{36}$/.test(devAfterNav) && devAfterNav === devAfterReload,
    devAfterNav + ' vs ' + devAfterReload);
  check('no page errors on hub/leaderboard', page.__errs.length === 0, page.__errs.join(' | '));
  await page.close();

  await browser.close();
  server.close();
  console.log('\nALL ' + passed + ' CHECKS PASSED');
}

main().catch((e) => { console.error(e); process.exit(1); });
