import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Helpers = require('../js/firebase-helpers.js');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('computeServerNowMs handles positive and negative clock skew accurately', () => {
  const local = 1700000000000;
  assert.equal(Helpers.computeServerNowMs(local, 4500), 1700000004500);
  assert.equal(Helpers.computeServerNowMs(local, -12000), 1699999988000);
  assert.equal(Helpers.computeServerNowMs(local, NaN), local);
});

test('computeRemainingMs handles running, paused, idle, ended, and backgrounded drift', () => {
  const runningTimer = Helpers.buildTimerState({
    phaseId: 'voting',
    durationMs: 30000,
    serverNowMs: 1000000,
    status: 'running'
  });
  assert.equal(runningTimer.endsAt, 1030000);
  assert.equal(Helpers.computeRemainingMs(runningTimer, 1010500), 19500);
  assert.equal(Helpers.computeRemainingMs(runningTimer, 1050000), 0);

  const pausedTimer = Helpers.buildTimerState({
    phaseId: 'peek',
    durationMs: 120000,
    serverNowMs: 1000000,
    status: 'paused',
    pausedRemainingMs: 47200
  });
  assert.equal(Helpers.computeRemainingMs(pausedTimer, 9999999), 47200);

  assert.equal(Helpers.computeRemainingMs({ status: 'idle', endsAt: 9999999 }, 1000), 0);
  assert.equal(Helpers.computeRemainingMs({ status: 'ended', endsAt: 9999999 }, 1000), 0);
});

test('buildActionId produces deterministic idempotent keys per phase and step', () => {
  const k1 = Helpers.buildActionId({
    round: 3,
    phase: 'vote',
    type: 'vote',
    playerSessionId: 'p_abc123',
    dedupeScope: 'phase'
  });
  const k2 = Helpers.buildActionId({
    round: 3,
    phase: 'vote',
    type: 'vote',
    playerSessionId: 'p_abc123',
    dedupeScope: 'phase'
  });
  assert.equal(k1, 'r3_vote_vote_p_abc123');
  assert.equal(k1, k2);

  const s1 = Helpers.buildActionId({
    round: 2,
    phase: 'play',
    step: 7,
    type: 'discard',
    playerSessionId: 'p_abc.1/2',
    dedupeScope: 'step'
  });
  assert.equal(s1, 'r2_play_s7_discard_p_abc_1_2');

  const sRandA = Helpers.buildActionId({
    round: 1,
    phase: 'play',
    step: '1700000000000:abcd',
    type: 'draw',
    playerSessionId: 'u1',
    dedupeScope: 'step'
  });
  const sRandB = Helpers.buildActionId({
    round: 1,
    phase: 'play',
    step: '1700000000000:efgh',
    type: 'draw',
    playerSessionId: 'u1',
    dedupeScope: 'step'
  });
  assert.notEqual(sRandA, sRandB);
});

test('ActionQueue deduplicates double-clicks, buffers offline actions, and retries with backoff', async () => {
  const q = new Helpers.ActionQueue({ backoffSchedule: [5, 10], maxRetries: 3 });
  const a1 = q.enqueue('r1_vote_vote_u1', { to: 'u2' });
  const dup = q.enqueue('r1_vote_vote_u1', { to: 'u2' });
  assert.equal(a1.queued, true);
  assert.equal(dup.queued, false);
  assert.equal(dup.duplicate, true);
  assert.equal(q.pendingCount(), 1);

  // Replaceable offline vote change updates payload when target intentionally changes
  const changed = q.enqueue('r1_vote_vote_u1', { to: 'u3' }, { replaceOnChange: true });
  assert.equal(changed.queued, true);
  assert.equal(changed.replaced, true);
  assert.equal(q.pendingCount(), 1);

  let attempts = 0;
  const written = [];
  const res = await q.flush(
    async (id, payload) => {
      attempts++;
      if (attempts < 2) {
        const err = new Error('transient');
        throw err;
      }
      written.push({ id, payload });
    },
    async () => {}
  );

  assert.equal(res.sent, 1);
  assert.equal(res.remaining, 0);
  assert.equal(written.length, 1);
  assert.equal(written[0].payload.to, 'u3');
});

test('Host failover detection & deterministic candidate ordering', () => {
  const now = 500000;
  const players = {
    h1: { name: 'Host', isConnected: false, lastSeen: now - 9500, turnOrder: 0, joinedAt: 100 },
    p2: { name: 'P2', isConnected: false, lastSeen: now - 5000, turnOrder: 1, joinedAt: 200 },
    p3: { name: 'P3', isConnected: true, lastSeen: now - 1000, turnOrder: 2, joinedAt: 300 },
    p4: { name: 'P4', isConnected: true, lastSeen: now - 1000, turnOrder: 3, joinedAt: 400 }
  };

  assert.equal(Helpers.shouldTriggerHostFailover(players, 'h1', now, 9000), true);
  assert.equal(Helpers.pickNextHostSessionId(players, 'h1', now, 30000), 'p3');

  // If host only briefly disconnected under graceMs, do not fail over yet (handles F5!)
  players.h1.lastSeen = now - 2000;
  assert.equal(Helpers.shouldTriggerHostFailover(players, 'h1', now, 9000), false);
});

test('esc prevents HTML/attribute XSS and stripUndefined removes undefined keys for RTDB', () => {
  const payload = '<img src=x onerror="alert(1)">\'&';
  const clean = Helpers.esc(payload);
  assert.equal(clean, '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;');
  assert.ok(!clean.includes('<'));
  assert.ok(!clean.includes('>'));

  const obj = Helpers.stripUndefined({ a: 1, b: undefined, c: [1, undefined, { d: undefined, e: 'ok' }] });
  assert.deepEqual(obj, { a: 1, c: [1, null, { e: 'ok' }] });
  assert.equal('b' in obj, false);
});

test('encodeRtdbState & decodeRtdbState preserve empty arrays, empty objects, nulls, sparse arrays, and special keys under real RTDB pruning', () => {
  const original = {
    g: {
      tab: [],
      log: [],
      votes: {},
      discard: ['r1a'],
      sparse: [null, null, 'R'],
      allNull: [null, null, null],
      nested: { emptyMap: {}, maybeNull: null },
      'k.with$dots/and[brackets]#': 42
    }
  };
  const encoded = Helpers.encodeRtdbState(original);
  // Ensure no invalid RTDB key chars exist anywhere on encoded wire keys
  function checkKeys(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(checkKeys); return; }
    for (const k of Object.keys(node)) {
      assert.equal(/[.#$\[\]\/]/.test(k), false, `Forbidden RTDB key leaked: ${k}`);
      checkKeys(node[k]);
    }
  }
  checkKeys(encoded);

  // Simulate real RTDB pruning stripping [], {}, null holes, and sparse arrays
  function simulateRtdbPrune(v) {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      const arr = v.map(simulateRtdbPrune);
      let last = -1;
      for (let i = 0; i < arr.length; i++) if (arr[i] !== null) last = i;
      if (last < 0) return null;
      let hole = false;
      for (let i = 0; i <= last; i++) if (arr[i] === null) hole = true;
      if (!hole) return arr.slice(0, last + 1);
      const map = {};
      arr.forEach((x, idx) => { if (x !== null) map[String(idx)] = x; });
      return map;
    }
    const out = {};
    for (const k of Object.keys(v)) {
      const c = simulateRtdbPrune(v[k]);
      if (c !== null && c !== undefined) out[k] = c;
    }
    return Object.keys(out).length ? out : null;
  }

  const pruned = simulateRtdbPrune(encoded);
  const decoded = Helpers.decodeRtdbState(pruned);
  assert.deepEqual(decoded, original);
});

test('database.rules.json is strict valid JSON with required privacy & authority rules', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'database.rules.json'), 'utf8');
  const parsed = JSON.parse(raw);

  assert.equal(parsed.rules['.read'], false);
  assert.equal(parsed.rules['.write'], false);
  // The parent grant is restricted to the verified Google admin already in the hub rules.
  const admin = "(auth != null && auth.token.firebase.sign_in_provider === 'google.com' && auth.token.email === 'gamiez02@gmail.com' && auth.token.email_verified === true)";
  assert.equal(parsed.rules.rooms['.read'], admin);
  assert.equal(parsed.rules.rooms['.write'], admin);

  const room = parsed.rules.rooms['$roomCode'];
  assert.ok(room.meta['.read'].includes('auth != null'));
  assert.ok(room.meta['.validate'].includes('$roomCode'));
  assert.ok(room.meta.hostSessionId['.write'].includes("child('isConnected').val() === false"));
  assert.equal(room.privateState['.read'], false);
  assert.ok(room.privateState['$playerSessionId']['.read'].includes('auth.uid === $playerSessionId'));
  assert.ok(room.hostState['.read'].includes('hostSessionId'));
  assert.ok(room.actions['.read'].includes('hostSessionId'));
  assert.ok(room.actions['$actionId']['.validate'].includes('playerSessionId'));
  assert.ok(room.players['$playerSessionId'].isConnected['.write'].includes('auth.uid === $playerSessionId'));
  assert.equal(room.players['$playerSessionId'].isConnected['.validate'], 'newData.isBoolean()');
  assert.ok(room.players['$playerSessionId'].lastSeen['.write'].includes('auth.uid === $playerSessionId'));
  assert.ok(room.players['$playerSessionId'].lastSeen['.validate'].includes('now + 60000'));
});

test('PRESENCE_DEFAULTS, isPlayerOnline, and evaluatePlayersPresence enforce heartbeat/stale and local-offline semantics deterministically', () => {
  assert.equal(Helpers.evaluatePlayersPresence, Helpers.evaluateRoomPresence);
  assert.deepEqual(Helpers.PRESENCE_DEFAULTS, {
    heartbeatIntervalMs: 1000,
    staleThresholdMs: 15000,
    livenessCheckIntervalMs: 300,
    presenceCheckIntervalMs: 300
  });

  const serverNow = 1000000;
  // 1. Fresh online player & exact threshold boundary
  assert.equal(Helpers.isPlayerOnline({ isConnected: true, lastSeen: serverNow - 4000 }, serverNow), true);
  assert.equal(Helpers.isPlayerOnline({ isConnected: true, lastSeen: serverNow - 15000 }, serverNow), true);
  // 2. Explicit socket disconnect overrides fresh lastSeen
  assert.equal(Helpers.isPlayerOnline({ isConnected: false, lastSeen: serverNow - 100 }, serverNow), false);
  // 3. Silent drop exceeds 15000ms stale threshold even while isConnected is still true
  assert.equal(Helpers.isPlayerOnline({ isConnected: true, lastSeen: serverNow - 15001 }, serverNow), false);
  // 4. Unresolved RTDB serverTimestamp sentinel while connected
  assert.equal(Helpers.isPlayerOnline({ isConnected: true, lastSeen: { '.sv': 'timestamp' } }, serverNow), true);
  assert.equal(Helpers.isPlayerOnline(null, serverNow), false);

  // Room-wide evaluator with skewed clock check (pass computed serverNow already adjusted for skew)
  const skewMs = 120000;
  const localNow = 1000000;
  const skewedServerNow = localNow + skewMs;
  const eval1 = Helpers.evaluatePlayersPresence(
    {
      b: { name: 'B', isConnected: true, lastSeen: skewedServerNow - 16000 },
      a: { name: 'A', isConnected: true, lastSeen: skewedServerNow - 2000 },
      c: { name: 'C', isConnected: false, lastSeen: skewedServerNow - 500 },
      d: { name: 'D', isConnected: true, lastSeen: { '.sv': 'timestamp' } }
    },
    skewedServerNow
  );
  const eval2 = Helpers.evaluatePlayersPresence(
    {
      d: { name: 'D', isConnected: true, lastSeen: { '.sv': 'timestamp' } },
      c: { name: 'C', isConnected: false, lastSeen: skewedServerNow - 500 },
      a: { name: 'A', isConnected: true, lastSeen: skewedServerNow - 2000 },
      b: { name: 'B', isConnected: true, lastSeen: skewedServerNow - 16000 }
    },
    skewedServerNow
  );

  assert.equal(eval1.players.a.isOnline, true);
  assert.equal(eval1.players.a.isStale, false);
  assert.equal(eval1.players.a.isLocalOffline, false);
  assert.equal(eval1.players.b.isOnline, false);
  assert.equal(eval1.players.b.isStale, true);
  assert.equal(eval1.players.b.rawIsConnected, true);
  assert.equal(eval1.players.b.presenceStatus, 'offline');
  assert.equal(eval1.players.c.isOnline, false);
  assert.equal(eval1.players.c.isStale, false);
  assert.equal(eval1.players.d.isOnline, true);
  assert.equal(eval1.players.d.isStale, false);
  assert.equal(eval1.onlineCount, 2);
  assert.equal(eval1.offlineCount, 2);
  assert.equal(eval1.signature, eval2.signature);
  assert.notEqual(eval1.signature, '');

  // Local-offline override immediately marks local session offline while leaving fresh peer online
  const localEval = Helpers.evaluatePlayersPresence(
    {
      a: { name: 'A', isConnected: true, lastSeen: skewedServerNow - 1000 },
      d: { name: 'D', isConnected: true, lastSeen: skewedServerNow - 1000 }
    },
    skewedServerNow,
    15000,
    { localSessionId: 'a', localOffline: true }
  );
  assert.equal(localEval.players.a.isOnline, false);
  assert.equal(localEval.players.a.isLocalOffline, true);
  assert.equal(localEval.players.a.isStale, false);
  assert.equal(localEval.players.a.presenceStatus, 'offline');
  assert.equal(localEval.players.d.isOnline, true);
});

