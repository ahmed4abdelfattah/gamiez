import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Helpers = require('../js/firebase-helpers.js');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function makeElementStub(tag = 'div', id = '') {
  const attrs = {};
  const style = new Proxy({}, { set: () => true, get: () => '' });
  const classList = {
    _set: new Set(),
    add(...xs) { xs.forEach(x => this._set.add(x)); },
    remove(...xs) { xs.forEach(x => this._set.delete(x)); },
    toggle(x, f) { if (f === undefined) { if (this._set.has(x)) this._set.delete(x); else this._set.add(x); } else if (f) this._set.add(x); else this._set.delete(x); },
    contains(x) { return this._set.has(x); }
  };
  const el = {
    tagName: String(tag).toUpperCase(),
    id,
    style,
    classList,
    className: '',
    value: '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    checked: false,
    children: [],
    dataset: {},
    clientWidth: 390,
    scrollWidth: 390,
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] ?? null; },
    removeAttribute(k) { delete attrs[k]; },
    append(...xs) { this.children.push(...xs); },
    appendChild(x) { this.children.push(x); return x; },
    replaceChildren(...xs) { this.children = [...xs]; },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 40, right: 100, bottom: 40 }; },
    focus() {},
    blur() {},
    scrollIntoView() {},
    click() {}
  };
  return el;
}

function loadGameEnvironment(htmlName) {
  const src = fs.readFileSync(path.join(ROOT, htmlName), 'utf8');
  const scriptMatches = [...src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const inlineCode = scriptMatches
    .filter(m => !/\bsrc\s*=/.test(m[1] || '') && (m[2] || '').trim())
    .map(m => m[2])
    .join('\n;\n');

  const elementsById = new Map();
  const getEl = (id) => {
    if (!elementsById.has(id)) elementsById.set(id, makeElementStub('div', id));
    return elementsById.get(id);
  };
  const storeMap = new Map();
  const storageStub = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => { storeMap.set(k, String(v)); },
    removeItem: (k) => { storeMap.delete(k); }
  };

  let capturedAdapter = null;
  let clockOffset = 0;

  const docStub = {
    body: makeElementStub('body', 'body'),
    documentElement: makeElementStub('html', 'html'),
    hidden: false,
    visibilityState: 'visible',
    getElementById: getEl,
    querySelector: (sel) => {
      if (sel && sel.startsWith('#')) return getEl(sel.slice(1));
      return makeElementStub('div');
    },
    querySelectorAll: () => [],
    createElement: (tag) => makeElementStub(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    createElementNS: (_ns, tag) => makeElementStub(tag),
    addEventListener() {},
    removeEventListener() {}
  };

  const timers = [];
  const sandbox = {
    console,
    Math, Date, JSON, Array, Object, String, Number, Boolean, Set, Map, RegExp, Error, Promise, URL, URLSearchParams,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
    crypto: webcrypto,
    navigator: { onLine: true, vibrate: () => {}, clipboard: { writeText: async () => {} } },
    location: { search: '', href: `http://127.0.0.1:8000/${htmlName}`, origin: 'http://127.0.0.1:8000', pathname: `/${htmlName}`, hash: '' },
    history: { replaceState() {}, pushState() {} },
    localStorage: storageStub,
    sessionStorage: storageStub,
    document: docStub,
    scrollTo: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({ id, fn, ms }); return id; },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    AudioContext: function () {
      return {
        state: 'running',
        currentTime: 0,
        resume: async () => {},
        createOscillator: () => ({ type: 'sine', frequency: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, start() {}, stop() {} }),
        createGain: () => ({ gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }),
        destination: {}
      };
    },
    webkitAudioContext: undefined,
    THREE: null,
    FirebaseRealtimeEngine: function () {},
    GamiezHelpers: Helpers,
    GamiezFirebase: {
      computeServerNowMs: Helpers.computeServerNowMs,
      computeRemainingMs: Helpers.computeRemainingMs,
      buildTimerState: Helpers.buildTimerState,
      getEstimatedServerNowMs: () => Date.now() + clockOffset,
      computeRemainingTimer: (t) => ({ remainingMs: Helpers.computeRemainingMs(t, Date.now() + clockOffset), remainingSec: 0, durationMs: 0, progress: 0, expired: false, status: 'idle', phaseId: 'idle', endsAt: 0 }),
      getConnectionHealth: () => ({ state: 'connected', label: 'متصل ومزامن' }),
      UI: {
        mountTopBar: () => ({ setRoom() {}, setConnectionState() {}, setMuted() {}, setHostVisible() {}, showBanner() {}, showToast() {} }),
        setMuted() {},
        setConnectionState() {},
        showBanner() {},
        showToast() {}
      },
      loadActiveSession: () => null,
      saveActiveSession: () => {},
      clearActiveSession: () => {},
      rejoinRoom: async () => ({ rejoined: false }),
      submitGameAction: async () => ({}),
      flushPendingActions: async () => ({}),
      normalizeArabic: Helpers.normalizeArabic
    },
    GamiezRoomBridge: {
      create(adapter) {
        capturedAdapter = adapter;
        return {
          init: async () => {},
          tryAutoRejoin: async () => false,
          rejoinRoom: async () => ({ rejoined: false }),
          onLeave: () => {},
          createRoom: async () => ({}),
          joinRoom: async () => ({}),
          send: async () => ({}),
          submitGameAction: async () => ({}),
          leaveRoom: async () => {},
          remainingMs: () => 0,
          serverNow: () => Date.now() + clockOffset,
          getEstimatedServerNowMs: () => Date.now() + clockOffset,
          getConnectionHealth: () => ({ state: 'connected', label: 'متصل ومزامن' }),
          getState: () => ({ connected: true, mySid: 'h1', hostSid: 'h1' })
        };
      }
    },
    addEventListener() {},
    removeEventListener() {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  // Prevent auto boot() network loops during pure engine load by wrapping boot safely if needed
  const wrappedCode = inlineCode + `\n;this.__TEST_EXPORTS__ = {
    get resolveNight() { return typeof resolveNight === 'function' ? resolveNight : null; },
    get evaluateWinCondition() { return typeof evaluateWinCondition === 'function' ? evaluateWinCondition : null; },
    get startRound() { return typeof startRound === 'function' ? startRound : null; },
    get computeResult() { return typeof computeResult === 'function' ? computeResult : null; },
    get afterVote() { return typeof afterVote === 'function' ? afterVote : null; },
    get afterCard() { return typeof afterCard === 'function' ? afterCard : null; },
    get startPower() { return typeof startPower === 'function' ? startPower : null; },
    get proceed() { return typeof proceed === 'function' ? proceed : null; },
    get CONFIG() { return typeof CONFIG !== 'undefined' ? CONFIG : null; },
    get QS() { return typeof QS !== 'undefined' ? QS : null; },
    get WORDS() { return typeof WORDS !== 'undefined' ? WORDS : null; },
    get FUS() { return typeof FUS !== 'undefined' ? FUS : null; },
    get EGY() { return typeof EGY !== 'undefined' ? EGY : null; },
    get PAIRS() { return typeof PAIRS !== 'undefined' ? PAIRS : null; },
    get CATD() { return typeof CATD !== 'undefined' ? CATD : null; },
    get TILES() { return typeof TILES !== 'undefined' ? TILES : null; },
    get ACTS() { return typeof ACTS !== 'undefined' ? ACTS : null; },
    get newDeck() { return typeof newDeck === 'function' ? newDeck : null; },
    get score() { return typeof score === 'function' ? score : null; },
    get receive() { return typeof receive === 'function' ? receive : null; },
    get buildDeck() { return typeof buildDeck === 'function' ? buildDeck : null; },
    get doPlay() { return typeof doPlay === 'function' ? doPlay : null; },
    get doLiar() { return typeof doLiar === 'function' ? doLiar : null; },
    get finishShot() { return typeof finishShot === 'function' ? finishShot : null; },
    get clueConflictsWithBoard() { return typeof clueConflictsWithBoard === 'function' ? clueConflictsWithBoard : null; },
    get doDraw() { return typeof doDraw === 'function' ? doDraw : null; },
    get doHit() { return typeof doHit === 'function' ? doHit : null; },
    get startGame() { return typeof startGame === 'function' ? startGame : null; },
    get judge() { return typeof judge === 'function' ? judge : null; }
  };`;

  vm.runInNewContext(wrappedCode, sandbox, { filename: htmlName });
  return { adapter: capturedAdapter, exports: sandbox.__TEST_EXPORTS__, sandbox };
}

function makeCtx(hostSid = 'h1', onlineSet = null) {
  let now = 1700000000000;
  return {
    hostSid,
    serverNow: () => now,
    advanceNow: (ms) => { now += ms; },
    isOnline: (id) => (onlineSet ? onlineSet.has(id) : true),
    buildTimer: ({ phaseId, durationMs = 0, status, serverNowMs }) =>
      Helpers.buildTimerState({ phaseId, durationMs, status, serverNowMs: serverNowMs ?? now })
  };
}

test('village.html preserves Boss skip override, night actions, win conditions, and role isolation', () => {
  const { adapter, exports } = loadGameEnvironment('village.html');
  assert.ok(adapter, 'village adapter captured');
  assert.equal(typeof exports.resolveNight, 'function');
  assert.equal(typeof exports.evaluateWinCondition, 'function');

  // Win condition checks
  assert.equal(exports.evaluateWinCondition({
    a: { isAlive: true, team: 'village', role: 'villager' },
    b: { isAlive: false, team: 'mafia', role: 'boss' }
  }).ended, true);

  // Armed sniper prevents Mafia numerical parity auto-win when 1v1
  const armed = exports.evaluateWinCondition({
    a: { isAlive: true, team: 'village', role: 'sniper', ammo: 1 },
    b: { isAlive: true, team: 'mafia', role: 'boss' }
  });
  assert.equal(armed.ended, false);

  // Disarmed sniper at 1v1 ends in Mafia victory
  const disarmed = exports.evaluateWinCondition({
    a: { isAlive: true, team: 'village', role: 'sniper', ammo: 0 },
    b: { isAlive: true, team: 'mafia', role: 'boss' }
  });
  assert.equal(disarmed.ended, true);

  // Boss explicit 'skip' overrides mafiaVotes
  const ctx = makeCtx('p1');
  const S = {
    phase: 'NIGHT',
    dayCount: 1,
    lastResolvedNight: 0,
    order: ['p1', 'p2', 'p3', 'p4', 'p5'],
    players: {
      p1: { id: 'p1', name: 'Boss', role: 'boss', team: 'mafia', isAlive: true },
      p2: { id: 'p2', name: 'Mafia', role: 'mafia', team: 'mafia', isAlive: true },
      p3: { id: 'p3', name: 'Doc', role: 'doctor', team: 'village', isAlive: true },
      p4: { id: 'p4', name: 'Villager', role: 'villager', team: 'village', isAlive: true },
      p5: { id: 'p5', name: 'Sil', role: 'silencer', team: 'mafia', isAlive: true }
    },
    nightActions: {
      bossTargets: { p1: 'skip' },
      mafiaVotes: { p2: 'p4' },
      doctorTargets: { p3: 'p3' },
      silencerTargets: { p5: 'p3' }
    },
    logs: []
  };
  exports.resolveNight(S, ctx);
  assert.equal(S.players.p4.isAlive, true, 'Boss skip prevents mafiaVotes kill');
  assert.equal(S.players.p3.isMuted, true, 'Silencer mutes target');

  // Verify secret isolation in buildBundle during NIGHT
  S.phase = 'NIGHT';
  const bundle = adapter.buildBundle(S, ctx);
  assert.equal(bundle.publicState.players.p1.role, '', 'publicState hides role during active game');
  assert.equal(bundle.privateStates.p1.role, 'boss', 'privateStates gives player their own role');
  assert.equal(bundle.privateStates.p4.role, 'villager');
});

test('atrash.html enforces monotonic roundSeq on skip and prevents stale answer submission', () => {
  const { adapter } = loadGameEnvironment('atrash.html');
  const ctx = makeCtx('h1');
  const S = adapter.createInitialState('h1', 'Host');
  adapter.handleAction(S, { type: 'hello', id: 'p2', name: 'Ali' }, ctx);
  adapter.handleAction(S, { type: 'hello', id: 'p3', name: 'Omar' }, ctx);

  assert.equal(adapter.handleAction(S, { type: 'start', id: 'h1', rounds: 5 }, ctx), true);
  assert.equal(S.phase, 'answer');
  assert.equal(S.roundSeq, 1);
  const seq1 = S.roundSeq;

  // Host skips round -> S.r decremented back to 0 then startRound increments r=1, roundSeq=2
  assert.equal(adapter.handleAction(S, { type: 'skip', id: 'h1' }, ctx), true);
  assert.equal(S.roundSeq, 2);

  // Stale answer tagged with old roundSeq=1 MUST fail
  const staleRes = adapter.handleAction(S, { type: 'answer', id: 'p2', roundSeq: seq1, v: 'قهوة' }, ctx);
  assert.equal(staleRes, false, 'stale answer from skipped roundSeq rejected');

  // Valid answer with current roundSeq succeeds
  const validRes = adapter.handleAction(S, { type: 'answer', id: 'p2', roundSeq: 2, v: 'شاي' }, ctx);
  assert.equal(validRes, true);
  assert.equal(S.ans.p2, 'شاي');

  // Secret isolation: publicState hides questions & deaf identity; deaf player receives S.pair[1]
  const bundle = adapter.buildBundle(S, ctx);
  assert.equal(bundle.publicState.qPublic, null);
  assert.equal(bundle.publicState.res, null);
  const nonDeaf = S.in.find(id => id !== S.deaf);
  assert.equal(bundle.privateStates[S.deaf].q, S.pair[1]);
  assert.equal(bundle.privateStates[nonDeaf].q, S.pair[0]);
  assert.notEqual(S.pair[0], S.pair[1]);
});

test('muamara.html preserves Chaos (no power on green) and secret role isolation', () => {
  const { adapter, exports } = loadGameEnvironment('muamara.html');
  assert.equal(typeof exports.afterVote, 'function');
  assert.equal(typeof exports.startPower, 'function');

  // Construct 5-player game in CONFIG[5] range (slot 3 has power on red track for >=5 players)
  const g = {
    phase: 'voteResult',
    step: 1,
    n: 5,
    round: 1,
    special: -1,
    players: [
      { id: 'h1', n: 'P1', role: 'citizen', alive: true, investigated: false },
      { id: 'p2', n: 'P2', role: 'citizen', alive: true, investigated: false },
      { id: 'p3', n: 'P3', role: 'citizen', alive: true, investigated: false },
      { id: 'p4', n: 'P4', role: 'criminal', alive: true, investigated: false },
      { id: 'p5', n: 'P5', role: 'accomplice', alive: true, investigated: false }
    ],
    pres: 0,
    chan: 1,
    fail: 1,
    red: 2,
    green: 0,
    used: {},
    last: null,
    deck: ['green', 'green', 'red', 'red', 'red'],
    discard: [],
    govs: [],
    log: [],
    opt: { peekDeckOn3Green: false, masterElectionWin: true },
    result: { ok: false, yes: 1, no: 4 }
  };

  // Second consecutive failure triggers Chaos -> increments g.red to 3 & marks g.used[3] = true
  exports.afterVote(g);
  assert.equal(g.phase, 'chaos');
  assert.equal(g.red, 3);
  assert.equal(g.used[3], true);
  assert.equal(g.last, 'chaos');

  // Later passing a GREEN policy must NOT trigger a presidential power even if red===3
  g.last = 'green';
  g.green = 1;
  g.phase = 'played';
  exports.afterCard(g);
  assert.notEqual(g.phase, 'power', 'Green policy must never grant a presidential power');

  // Secret isolation check
  const ctx = makeCtx('h1');
  const S = adapter.createInitialState('h1', 'Host');
  for (let i = 2; i <= 5; i++) adapter.handleAction(S, { type: 'hello', id: 'p' + i, name: 'P' + i }, ctx);
  assert.equal(adapter.handleAction(S, { type: 'start', id: 'h1' }, ctx), true);
  const bundle = adapter.buildBundle(S, ctx);
  assert.equal(bundle.publicState.g.players[0].role, null, 'public players omit roles');
  const criminalPid = S.g.players.find(pl => pl.role === 'criminal').u;
  const citizenPid = S.g.players.find(pl => pl.role === 'citizen').u;
  assert.equal(bundle.privateStates[citizenPid].role, 'citizen');
  assert.equal(bundle.privateStates[citizenPid].allies.length, 0, 'citizens cannot see evil allies');
  assert.ok(Array.isArray(bundle.privateStates[criminalPid].allies) && bundle.privateStates[criminalPid].allies.length >= 1, 'criminal sees evil allies');
});

test('aila.html handles steal turn handoff when opposing captain disconnects and steal skip', () => {
  const { adapter } = loadGameEnvironment('aila.html');
  const online = new Set(['h1', 'p2', 'p3', 'p4']);
  const ctx = makeCtx('h1', online);
  const S = adapter.createInitialState('h1', 'Host');
  // Set auto judge so host plays team 0
  adapter.handleAction(S, { type: 'hello', id: 'p2', name: 'P2' }, ctx);
  adapter.handleAction(S, { type: 'hello', id: 'p3', name: 'Cap1' }, ctx);
  adapter.handleAction(S, { type: 'hello', id: 'p4', name: 'Alt1' }, ctx);
  adapter.handleAction(S, { type: 'team', id: 'h1', t: 0 }, ctx);
  adapter.handleAction(S, { type: 'team', id: 'p2', t: 0 }, ctx);
  adapter.handleAction(S, { type: 'team', id: 'p3', t: 1 }, ctx);
  adapter.handleAction(S, { type: 'team', id: 'p4', t: 1 }, ctx);
  adapter.handleAction(S, { type: 'cap', id: 'p3' }, ctx);
  assert.equal(adapter.handleAction(S, { type: 'start', id: 'h1' }, ctx), true);

  // Move to play controlled by team 0 with 2 strikes, 3rd strike triggers 'steal' to team 1 captain p3
  S.g.phase = 'play';
  S.g.ctrl = 0;
  S.g.strikes = 2;
  S.g.turn = 'h1';
  S.g.bank = 50;
  S.g.open = S.g.q[1].map(() => false);
  const stepPlay = S.g.step;
  assert.equal(adapter.handleAction(S, { type: 'ans', id: 'h1', step: stepPlay, text: 'zzzzxqwp' }, ctx), true);
  assert.equal(S.g.phase, 'steal');
  assert.equal(S.g.turn, 'p3');

  // Now simulate captain p3 disconnecting -> offline handoff picks p4 on answer
  online.delete('p3');
  const stepSteal = S.g.step;
  assert.equal(adapter.handleAction(S, { type: 'ans', id: 'p4', step: stepSteal, text: S.g.q[1][0][0] }, ctx), true);
  assert.equal(S.g.phase, 'roundEnd');
  assert.equal(S.g.result.team, 1, 'Connected teammate completed steal cleanly');
});

test('khalia.html places أمستردام under أ and الجزائر under ج', () => {
  const { exports } = loadGameEnvironment('khalia.html');
  const QS = exports.QS;
  assert.ok(QS && QS['أ'] && QS['ج']);
  assert.equal(Object.keys(QS).length, 28, 'all 28 Arabic letters present');
  assert.ok(QS['أ'].some(q => q[1] === 'أمستردام'), 'أمستردام is in QS["أ"]');
  assert.ok(!QS['أ'].some(q => q[1] === 'الجزائر'), 'الجزائر is NOT in QS["أ"]');
  assert.ok(QS['ج'].some(q => q[1] === 'الجزائر'), 'الجزائر is in QS["ج"]');
});

test('phase10.html supports empty-stock lone Skip fallback, natural-before-wild doHit, 4/6 team rule, and hand isolation', () => {
  const { adapter, exports } = loadGameEnvironment('phase10.html');
  const ctx = makeCtx('h1');
  const S = adapter.createInitialState('h1', 'Host');
  // Add 2 more players (total 3, odd) and enable teams -> startGame must force teams=false for 3 players
  adapter.handleAction(S, { type: 'hello', id: 'p2', name: 'P2' }, ctx);
  adapter.handleAction(S, { type: 'hello', id: 'p3', name: 'P3' }, ctx);
  adapter.handleAction(S, { type: 'set', id: 'h1', set: { teams: true } }, ctx);
  adapter.handleAction(S, { type: 'start', id: 'h1' }, ctx);
  assert.equal(S.g.teams, false, 'teams forced off when player count is 3 (must be even >= 4)');

  // Now test 4 players allows teams:true
  const S4 = adapter.createInitialState('h1', 'Host');
  ['p2', 'p3', 'p4'].forEach(id => adapter.handleAction(S4, { type: 'hello', id, name: id }, ctx));
  adapter.handleAction(S4, { type: 'set', id: 'h1', set: { teams: true } }, ctx);
  adapter.handleAction(S4, { type: 'start', id: 'h1' }, ctx);
  assert.equal(S4.g.teams, true, 'teams allowed with 4 players');

  // Empty stock + lone Skip card in discard can be drawn via discard OR stock action without deadlock
  S.g.phase = 'play';
  S.g.step = 'draw';
  S.g.turn = 0;
  S.g.stock = [];
  S.g.discard = ['S1'];
  assert.equal(exports.doDraw(S, { id: S.g.players[0].u, src: 'stock' }, ctx), true);
  assert.ok(S.g.players[0].hand.includes('S1'));
  assert.equal(S.g.step, 'act');

  // doHit places natural cards before Wildcards even if Wildcard comes first in input array
  const p0 = S.g.players[0];
  const u0 = S.g.units[p0.uk];
  u0.done = true;
  p0.hand = ['W1', 'r5a']; // 2 cards with float=false -> stops after placing 1 card, must pick r5a before W1
  S.g.tab = [{ id: 'G1', uk: p0.uk, by: 0, t: 'set', v: 5, cards: [{ c: 'b5a', v: 5 }, { c: 'g5a', v: 5 }] }];
  S.g.step = 'act';
  assert.equal(exports.doHit(S, { id: p0.u, gid: 'G1', cards: ['W1', 'r5a'], end: 'hi' }, ctx), true);
  assert.ok(p0.hand.includes('W1'), 'Wildcard kept while natural r5a placed first');
  assert.ok(!p0.hand.includes('r5a'));

  // Secret isolation check
  const bundle = adapter.buildBundle(S, ctx);
  assert.equal(bundle.publicState.g.players[0].hand, undefined, 'publicState omits hands');
  assert.deepEqual(bundle.privateStates.h1.hand, p0.hand);
});

test('shefra.html preserves 239 WORDS, Arabic normalized clue check, and Spymaster key isolation', () => {
  const { adapter, exports } = loadGameEnvironment('shefra.html');
  assert.equal(exports.WORDS.length, 239, '239 Arabic Codenames words preserved');
  assert.equal(typeof exports.clueConflictsWithBoard, 'function');

  const board = ['أمل', 'مدرسة', 'الكهرباء', 'مستشفى'];
  assert.equal(exports.clueConflictsWithBoard('امل', board), true, 'normalizes alef أ -> ا');
  assert.equal(exports.clueConflictsWithBoard('مدرسه', board), true, 'normalizes teh marbuta ة -> ه');
  assert.equal(exports.clueConflictsWithBoard('الأمل', board), true, 'catches ال-prefixed conflict');
  assert.equal(exports.clueConflictsWithBoard('كهرباء', board), true, 'catches unprefixed matching ال word');
  assert.equal(exports.clueConflictsWithBoard('مستشفي', board), true, 'normalizes ى -> ي');
  assert.equal(exports.clueConflictsWithBoard('بحر', board), false, 'allows unrelated clue');

  // Verify Spymaster key isolation in online buildBundle
  const ctx = makeCtx('h1');
  const S = adapter.createInitialState('h1', 'SpyR');
  // h1 is R spy, add R op (p2), B spy (p3), B op (p4)
  adapter.handleAction(S, { type: 'hello', id: 'p2', name: 'OpR' }, ctx);
  adapter.handleAction(S, { type: 'role', id: 'p2', team: 'R', role: 'op' }, ctx);
  adapter.handleAction(S, { type: 'hello', id: 'p3', name: 'SpyB' }, ctx);
  adapter.handleAction(S, { type: 'role', id: 'p3', team: 'B', role: 'spy' }, ctx);
  adapter.handleAction(S, { type: 'hello', id: 'p4', name: 'OpB' }, ctx);
  adapter.handleAction(S, { type: 'role', id: 'p4', team: 'B', role: 'op' }, ctx);
  assert.equal(adapter.handleAction(S, { type: 'start', id: 'h1' }, ctx), true);

  const bundle = adapter.buildBundle(S, ctx);
  assert.equal(bundle.publicState.g.key, undefined, 'key is never in publicState during active play');
  assert.equal(bundle.privateStates.h1.key.length, 25, 'Red Spymaster sees all 25 keys');
  assert.equal(bundle.privateStates.p3.key.length, 25, 'Blue Spymaster sees all 25 keys');
  assert.equal(bundle.privateStates.p2.key, null, 'Red Operative gets key: null');
  assert.equal(bundle.privateStates.p4.key, null, 'Blue Operative gets key: null');
});

test('kelma.html preserves 6,707 WORDS and host accept returns penalty card & resets turn timer', () => {
  const { adapter, exports } = loadGameEnvironment('kelma.html');
  assert.equal(exports.FUS.size, 6687, '6,687 Fusha 3-letter words preserved');
  assert.equal(exports.EGY.size, 20, '20 Egyptian 3-letter words preserved');

  const ctx = makeCtx('h1');
  const S = adapter.createInitialState('h1', 'Host');
  adapter.handleAction(S, { type: 'hello', id: 'p2', name: 'Player2' }, ctx);
  assert.equal(adapter.handleAction(S, { type: 'start', id: 'h1' }, ctx), true);

  S.phase = 'play';
  S.turn = 0; // h1's turn
  S.word = ['ك', 'ت', 'ب'];
  const baseDeckLen = S.deck.length;
  // Give h1 an exact custom hand with non-joker card so we force an unrecognized word override
  S.p.h1.hand = [{ id: 'c_test', f: ['ظ', 'ض'], joker: false }, { id: 'c_keep', f: ['ب', 'ت'], joker: false }];
  assert.equal(adapter.handleAction(S, { type: 'play', id: 'h1', card: 'c_test', at: 0, side: 0, n: S.n }, ctx), true);
  assert.ok(S.reject, 'rejected word queued for host accept override');
  const drawnId = S.reject.drawn;
  assert.ok(S.p.h1.hand.some(c => c.id === drawnId), 'player received penalty drawn card');

  // Advance clock and host accepts override
  ctx.advanceNow(10000);
  const oldEnd = S.end;
  assert.equal(adapter.handleAction(S, { type: 'accept', id: 'h1' }, ctx), true);
  assert.ok(!S.p.h1.hand.some(c => c.id === drawnId), 'drawn penalty card removed from hand');
  assert.equal(S.deck.some(c => c.id === drawnId), true, 'drawn penalty card returned into S.deck');
  assert.equal(S.deck.length, baseDeckLen, 'deck length restored without losing cards');
  assert.ok(S.end > oldEnd, 'host accept resets turn timer via newTurn');
  assert.equal(S.reject, null);

  // Verify host-only reject override & isolated hands
  const bundle = adapter.buildBundle(S, ctx);
  assert.equal(bundle.publicState.players[0].hand, undefined);
  assert.ok(Array.isArray(bundle.privateStates.h1.hand));
  assert.ok(Array.isArray(bundle.privateStates.p2.hand));
});

test('dmaghna-wahda, domino, and huroof preserve datasets and secret isolation', () => {
  const dw = loadGameEnvironment('dmaghna-wahda.html');
  assert.equal(dw.exports.PAIRS.length, 35, '35 opposite pairs preserved');
  const dwCtx = makeCtx('h1');
  const dwS = dw.adapter.createInitialState('h1', 'Host');
  dw.adapter.handleAction(dwS, { type: 'hello', id: 'p2', name: 'P2' }, dwCtx);
  dw.adapter.handleAction(dwS, { type: 'hello', id: 'p3', name: 'P3' }, dwCtx);
  assert.equal(dw.adapter.handleAction(dwS, { type: 'start', id: 'h1' }, dwCtx), true);
  const dwBundle = dw.adapter.buildBundle(dwS, dwCtx);
  assert.equal(dwBundle.publicState.target, null, 'target hidden from publicState during clue phase');
  assert.equal(typeof dwBundle.privateStates[dwS.leader].target, 'number', 'leader gets target');
  assert.equal(dwBundle.privateStates[dwS.order.find(id => id !== dwS.leader)].target, null);

  const hu = loadGameEnvironment('huroof.html');
  assert.equal(Object.keys(hu.exports.CATD).length, 37, '37 huroof categories preserved');
});

test('domino.html preserves 36 tiles, 2v2 teams, and private hand isolation', () => {
  const { adapter, exports } = loadGameEnvironment('domino.html');
  assert.equal(exports.TILES.length, 28, '28 numeric domino tiles preserved');
  assert.equal(exports.ACTS.length, 8, '8 action tiles preserved (36 total)');

  const ctx = makeCtx('h1');
  const S = adapter.createInitialState('h1', 'Host');
  ['p2', 'p3', 'p4'].forEach((id) => adapter.handleAction(S, { type: 'hello', id, name: id }, ctx));
  adapter.handleAction(S, { type: 'set', id: 'h1', set: { target: 150, draw: 'until', teams: true, turn: 30 } }, ctx);
  assert.equal(adapter.handleAction(S, { type: 'start', id: 'h1' }, ctx), true);
  assert.equal(S.g.teams, true, '2v2 teams enabled for 4 players');
  assert.equal(S.g.board.length, 1, 'round 1 starter automatically places highest tile on board');
  const starterIdx = S.g.start;
  S.g.players.forEach((p, idx) => {
    assert.equal(p.hand.length, idx === starterIdx ? 6 : 7, 'starter has 6 left, others hold 7');
  });

  const bundle = adapter.buildBundle(S, ctx);
  assert.equal(bundle.publicState.g.players[0].hand, undefined, 'publicState omits tile hand');
  assert.equal(bundle.publicState.g.players[0].n, S.g.players[0].hand.length, 'publicState exposes card count only');
  assert.equal(bundle.privateStates.h1.hand.length, S.g.players[0].hand.length, 'privateState holds own tiles');
  assert.equal(bundle.privateStates.p2.hand.length, S.g.players[1].hand.length);
});

test('eqlib7.html preserves 94-card deck, Flip-7 + x2 scoring, and Second Chance save', () => {
  const { adapter, exports } = loadGameEnvironment('eqlib7.html');
  assert.equal(exports.newDeck().length, 94, '94-card Flip-7 deck preserved');

  // Verify score(): sum of numbers * x2 + flat modifiers + 15 Flip-7 bonus
  const flipHand = {
    status: 'stay',
    line: [
      { t: 'n', v: 1 }, { t: 'n', v: 2 }, { t: 'n', v: 3 }, { t: 'n', v: 4 },
      { t: 'n', v: 5 }, { t: 'n', v: 6 }, { t: 'n', v: 7 },
      { t: 'm', v: 'x2' }, { t: 'm', v: 10 }
    ]
  };
  // Numbers sum = 28, x2 = 56, +10 = 66, +15 Flip-7 = 81
  assert.equal(exports.score(flipHand), 81);
  assert.equal(exports.score({ status: 'bust', line: [{ t: 'n', v: 12 }] }), 0);

  // Verify Second Chance saves duplicate number once without busting, then second duplicate busts
  const S = {
    g: {
      players: [{ u: 'h1', name: 'H1', line: [{ t: 'n', v: 5 }], sc: true, status: 'active' }],
      q: [], discard: [], step: 1, ev: { n: 0 }, log: [], next: 0, phase: 'play', wait: null, target: 200
    }
  };
  exports.receive(S, 0, { t: 'n', v: 5 });
  assert.equal(S.g.players[0].status, 'active', 'Second Chance prevented bust on first duplicate');
  assert.equal(S.g.players[0].sc, false, 'Second Chance consumed');
  exports.receive(S, 0, { t: 'n', v: 5 });
  assert.equal(S.g.players[0].status, 'bust', 'Second duplicate busts once sc is spent');
});

test('liarsbar.html preserves 20-card deck, isolates bluff/bullet until reveal, and handles liar resolution', () => {
  const { adapter, exports } = loadGameEnvironment('liarsbar.html');
  const ctx = makeCtx('h1');
  const S = adapter.createInitialState('h1', 'Host');
  adapter.handleAction(S, { type: 'hello', id: 'p2', name: 'P2' }, ctx);
  adapter.handleAction(S, { type: 'hello', id: 'p3', name: 'P3' }, ctx);
  assert.equal(exports.buildDeck({ g: { players: [{}, {}, {}], cfg: { hand: 5, devil: 0 } } }).length, 20, '20-card Liars Bar deck preserved');

  assert.equal(adapter.handleAction(S, { type: 'start', id: 'h1' }, ctx), true);
  // Set deterministic turn & hand for h1 to play a lie card
  S.g.phase = 'play';
  S.g.turn = 0;
  S.g.table = 'Q';
  S.g.players[0].hand = ['K', 'A', 'Q', 'K', 'A'];
  assert.equal(exports.doPlay(S, { id: 'h1', i: [0] }, ctx), true);

  // During active play, publicState hides actual played card & revolver bullet chamber
  const playBundle = adapter.buildBundle(S, ctx);
  assert.equal(playBundle.publicState.g.last.cards, undefined, 'bluff cards hidden before reveal');
  assert.equal(playBundle.publicState.g.last.n, 1);
  assert.equal(playBundle.publicState.g.players[0].bullet, undefined, 'bullet chamber hidden');
  assert.equal(playBundle.publicState.g.players[0].hand, undefined, 'player hand hidden');
  assert.equal(playBundle.privateStates.h1.hand.length, 4);

  // Next player calls Liar -> reveals bluff cards and triggers shot against liar (h1)
  assert.equal(exports.doLiar(S, { id: S.g.players[S.g.turn].u }, ctx), true);
  assert.equal(S.g.phase, 'reveal');
  assert.equal(S.g.reveal.liar, true);
  assert.equal(S.g.shots[0].p, 0);
});

test('phase10.html host exit leaves room (failover) instead of cancelling to lobby; departed seat timer-plays', () => {
  // Regression: the in-game خروج button used to send {type:'lobby'} for the
  // host (S.g = null for everyone) and bridge.leaveRoom() only for guests.
  const src = fs.readFileSync(path.join(ROOT, 'phase10.html'), 'utf8');
  assert.ok(!src.includes("if (H_) send({ type: 'lobby' }"), 'host exit must not cancel the match to lobby');
  assert.ok(src.includes("bridge.leaveRoom(); }, 'ghost sm x')"), 'exit button leaves the room for host and guest alike');

  const { adapter } = loadGameEnvironment('phase10.html');
  const hostCtx = makeCtx('h1');
  let S = adapter.createInitialState('h1', 'Host');
  adapter.handleAction(S, { type: 'hello', id: 'p2', name: 'P2' }, hostCtx);
  adapter.handleAction(S, { type: 'start', id: 'h1' }, hostCtx);
  assert.equal(S.g.players.length, 2);
  assert.equal(S.g.turn, 0, 'host starts round 1');
  assert.equal(S.g.step, 'draw');
  const hostHand = [...S.g.players[0].hand];
  const deadline = S.g.dl;

  // Host leaves/disconnects mid-turn: bridge marks presence offline, guest is
  // promoted after the failover grace and restores the serialized hostState.
  const guestCtx = makeCtx('p2');
  S = adapter.restoreState(JSON.parse(JSON.stringify(S)), guestCtx);
  assert.deepEqual(S.g.players.map(p => p.u), ['h1', 'p2'], 'seats are not renumbered or dropped');
  assert.deepEqual(S.g.players[0].hand, hostHand, 'departed host hand is preserved');
  assert.equal(S.g.dl, deadline, 'turn deadline is preserved across failover');
  assert.equal(adapter.onTick(S, guestCtx), false, 'no auto-play before the deadline');

  // At the deadline the new host auto-draws for the absent host (+8s to act),
  // then auto-discards and the turn passes to the remaining player.
  guestCtx.advanceNow(91000);
  assert.equal(adapter.onTick(S, guestCtx), true);
  assert.equal(S.g.step, 'act');
  assert.equal(S.g.players[0].hand.length, hostHand.length + 1);
  guestCtx.advanceNow(8001);
  assert.equal(adapter.onTick(S, guestCtx), true);
  assert.equal(S.g.turn, 1, 'turn passes to the remaining player');
  assert.equal(S.g.step, 'draw');
  assert.equal(S.g.players[0].hand.length, hostHand.length);

  // Returning old host rejoins the same seat/hand as a guest; host-only
  // controls now belong to the replacement host.
  assert.equal(adapter.handleAction(S, { type: 'hello', id: 'h1', name: 'Host', rejoin: true }, guestCtx), true);
  const bundle = adapter.buildBundle(S, guestCtx);
  assert.equal(bundle.privateStates.h1.seat, 0);
  assert.deepEqual(bundle.privateStates.h1.hand, S.g.players[0].hand);
  assert.equal(bundle.playersPatch.h1.isHost, false);
  assert.equal(bundle.playersPatch.p2.isHost, true);
  assert.equal(adapter.handleAction(S, { type: 'lobby', id: 'h1' }, guestCtx), false, 'departed host cannot cancel the match');

  // Remaining player can finish the round; replacement host starts the next.
  S.g.players[1].hand = ['r5a'];
  S.g.step = 'act';
  assert.equal(adapter.handleAction(S, { type: 'discard', id: 'p2', c: 'r5a' }, guestCtx), true);
  assert.equal(S.g.phase, 'roundEnd');
  assert.equal(adapter.handleAction(S, { type: 'next', id: 'p2' }, guestCtx), true);
  assert.equal(S.g.phase, 'play');
  assert.equal(S.g.round, 2);
  assert.equal(S.g.players.length, 2, 'departed host seat survives into the next round');

  // At match end only the replacement host can return everyone to the lobby.
  S.g.phase = 'over';
  assert.equal(adapter.handleAction(S, { type: 'lobby', id: 'h1' }, guestCtx), false);
  assert.equal(adapter.handleAction(S, { type: 'lobby', id: 'p2' }, guestCtx), true);
  assert.equal(S.g, null);
});
