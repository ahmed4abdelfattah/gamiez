import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FirebaseRealtimeEngine = require('../js/firebase-realtime-engine.js');

function createInMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    dump() { return Object.fromEntries(map.entries()); }
  };
}

function createMemoryRtdbAdapter() {
  let db = {};
  let serverSkewMs = 0;
  let connected = true;
  let forceWriteFailOnce = 0;
  const infoConnListeners = [];
  const infoSkewListeners = [];
  const pathListeners = [];
  const disconnectOps = [];

  const split = (p) => String(p || '').split('/').filter(Boolean);
  const clone = (v) => (v == null || typeof v !== 'object' ? v : JSON.parse(JSON.stringify(v)));
  const resolveSv = (val, now) => {
    if (val === null || val === undefined) return null;
    if (typeof val !== 'object') return val;
    if (val['.sv'] === 'timestamp') return now;
    if (Array.isArray(val)) {
      const items = val.map((x) => resolveSv(x, now));
      let last = -1;
      for (let i = 0; i < items.length; i++) if (items[i] !== null && items[i] !== undefined) last = i;
      if (last < 0) return null;
      let hole = false;
      for (let i = 0; i <= last; i++) if (items[i] === null || items[i] === undefined) { hole = true; break; }
      if (!hole) return items.slice(0, last + 1);
      const map = {};
      for (let i = 0; i < items.length; i++) if (items[i] !== null && items[i] !== undefined) map[String(i)] = items[i];
      return map;
    }
    const o = {};
    for (const k of Object.keys(val)) {
      if (!k || /[.#$\[\]\/]/.test(k)) throw new Error('INVALID_RTDB_KEY: ' + k);
      const c = resolveSv(val[k], now);
      if (c !== null && c !== undefined) o[k] = c;
    }
    return Object.keys(o).length ? o : null;
  };
  const getAt = (p) => {
    let cur = db;
    for (const s of split(p)) {
      if (!cur || typeof cur !== 'object' || !(s in cur)) return null;
      cur = cur[s];
    }
    return clone(cur);
  };
  const setAt = (p, v, now) => {
    const segs = split(p);
    const rv = resolveSv(v, now);
    if (!segs.length) { db = rv || {}; return; }
    let cur = db;
    for (let i = 0; i < segs.length - 1; i++) {
      if (!cur[segs[i]] || typeof cur[segs[i]] !== 'object') {
        if (rv == null) return;
        cur[segs[i]] = {};
      }
      cur = cur[segs[i]];
    }
    const last = segs[segs.length - 1];
    if (rv == null) delete cur[last];
    else cur[last] = rv;
  };
  const snap = (k, v) => ({
    key: k,
    val: () => clone(v),
    exists: () => v !== null && v !== undefined
  });
  const notifyAll = () => {
    for (const l of pathListeners) l.fn(snap(split(l.path).pop() || null, getAt(l.path)));
  };

  function ref(rawPath) {
    const path = split(rawPath).join('/');
    return {
      key: split(path).pop() || null,
      child: (sub) => ref(path ? `${path}/${split(sub).join('/')}` : split(sub).join('/')),
      on(evt, fn) {
        if (path === '.info/connected') { infoConnListeners.push(fn); fn(snap('connected', connected)); return fn; }
        if (path === '.info/serverTimeOffset') { infoSkewListeners.push(fn); fn(snap('serverTimeOffset', serverSkewMs)); return fn; }
        if (evt === 'value') { pathListeners.push({ path, evt, fn }); fn(snap(this.key, getAt(path))); }
        return fn;
      },
      off(evt, fn) {
        if (path === '.info/connected') {
          const i = infoConnListeners.indexOf(fn);
          if (i >= 0) infoConnListeners.splice(i, 1);
          return;
        }
        if (path === '.info/serverTimeOffset') {
          const i = infoSkewListeners.indexOf(fn);
          if (i >= 0) infoSkewListeners.splice(i, 1);
          return;
        }
        for (let i = pathListeners.length - 1; i >= 0; i--) {
          if (pathListeners[i].path === path && (!fn || pathListeners[i].fn === fn)) pathListeners.splice(i, 1);
        }
      },
      async once() {
        if (!connected) throw new Error('DISCONNECTED');
        return snap(split(path).pop() || null, getAt(path));
      },
      async set(val) {
        if (forceWriteFailOnce > 0) { forceWriteFailOnce--; throw new Error('TRANSIENT_ERR'); }
        if (!connected) throw new Error('DISCONNECTED');
        setAt(path, val, Date.now() + serverSkewMs);
        notifyAll();
      },
      async update(map) {
        if (forceWriteFailOnce > 0) { forceWriteFailOnce--; throw new Error('TRANSIENT_ERR'); }
        if (!connected) throw new Error('DISCONNECTED');
        const now = Date.now() + serverSkewMs;
        for (const rel of Object.keys(map || {})) setAt(path ? `${path}/${rel}` : rel, map[rel], now);
        notifyAll();
      },
      async remove() {
        setAt(path, null, Date.now());
        notifyAll();
      },
      async transaction(fn) {
        const cur = getAt(path);
        const next = fn(clone(cur));
        if (next === undefined) return { committed: false, snapshot: snap(split(path).pop() || null, cur) };
        setAt(path, next, Date.now() + serverSkewMs);
        notifyAll();
        return { committed: true, snapshot: snap(split(path).pop() || null, getAt(path)) };
      },
      onDisconnect() {
        return {
          set(val) { disconnectOps.push({ path, val }); return Promise.resolve(); },
          cancel() {
            for (let i = disconnectOps.length - 1; i >= 0; i--) {
              if (disconnectOps[i].path === path) disconnectOps.splice(i, 1);
            }
            return Promise.resolve();
          }
        };
      }
    };
  }

  return {
    db: { ref },
    setSkew(ms) { serverSkewMs = ms; infoSkewListeners.forEach((fn) => fn(snap('serverTimeOffset', ms))); },
    setConnected(ok) {
      connected = ok;
      if (!ok) {
        const now = Date.now() + serverSkewMs;
        while (disconnectOps.length) {
          const op = disconnectOps.shift();
          setAt(op.path, op.val, now);
        }
      }
      infoConnListeners.forEach((fn) => fn(snap('connected', ok)));
      notifyAll();
    },
    getDisconnectOpsCount() { return disconnectOps.length; },
    failNextWrites(n) { forceWriteFailOnce = n; },
    getDb: () => db
  };
}

test('FirebaseRealtimeEngine persists session, computes server timers, preserves empty arrays/objects through RTDB pruning, and cancels onDisconnect on leaveRoom', async () => {
  const mem = createMemoryRtdbAdapter();
  const storage = createInMemoryStorage();
  const eng = new FirebaseRealtimeEngine({
    gameType: 'phase10',
    storage,
    testAdapter: async () => ({ db: mem.db, ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } } })
  });

  await eng.init('phase10');
  mem.setSkew(30000); // Server is +30s relative to local clock
  const est = eng.getEstimatedServerNowMs();
  assert.ok(Math.abs(est - (Date.now() + 30000)) < 100);

  const created = await eng.createRoom({ gameType: 'phase10', hostName: 'Host', roomCode: '4242' });
  assert.equal(created.roomCode, '4242');
  assert.equal(eng.roomCode, '4242');
  assert.ok(eng.sessionId.length >= 4);

  // Set phase timer using server clock & verify dynamic remaining computation
  const timer = await eng.setPhaseTimer('4242', { phaseId: 'play', durationMs: 45000, status: 'running' });
  assert.equal(timer.phaseId, 'play');
  assert.equal(timer.durationMs, 45000);
  const rem = eng.computeRemainingTimer(timer);
  assert.ok(rem.remainingMs >= 44500 && rem.remainingMs <= 45000);
  assert.equal(rem.remainingSec, 45);
  assert.equal(rem.expired, false);

  let receivedPub = null;
  let receivedPriv = null;
  const sub = eng.subscribeRoom('4242', eng.sessionId, {
    onPublicState(v) { receivedPub = v; },
    onPrivateState(v) { receivedPriv = v; }
  });

  // Commit empty arrays/objects/sparse null arrays + award player points before simulating disconnect & reload
  await eng.commitHostBundle('4242', {
    metaPatch: { phase: 'play', round: 1 },
    playersPatch: { [eng.sessionId]: { score: 25, status: 'alive' } },
    publicState: { g: { tab: [], log: [], owner: [null, null, 0], votes: {} } },
    privateStates: { [eng.sessionId]: { role: 'seer', emptyObj: {}, hand: [] } }
  });

  assert.deepEqual(receivedPub.g.tab, []);
  assert.deepEqual(receivedPub.g.log, []);
  assert.deepEqual(receivedPub.g.owner, [null, null, 0]);
  assert.deepEqual(receivedPub.g.votes, {});
  assert.deepEqual(receivedPriv.hand, []);
  assert.deepEqual(receivedPriv.emptyObj, {});
  sub.unsubscribe();

  // Abrupt disconnect fires onDisconnect -> isConnected=false, score & role preserved!
  mem.setConnected(false);
  const droppedPlayer = mem.getDb().rooms['4242'].players[eng.sessionId];
  assert.equal(droppedPlayer.isConnected, false);
  assert.equal(droppedPlayer.score, 25);
  assert.equal(mem.getDb().rooms['4242'].privateState[eng.sessionId].role, 'seer');

  // Reconnect & rejoin with fresh engine instance sharing storage (simulating F5 reload)
  mem.setConnected(true);
  const engReloaded = new FirebaseRealtimeEngine({
    gameType: 'phase10',
    storage,
    testAdapter: async () => ({ db: mem.db, ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } } })
  });
  const rejoined = await engReloaded.rejoinRoom();
  assert.equal(rejoined.rejoined, true);
  assert.equal(rejoined.isRejoin, true);
  assert.equal(rejoined.roomCode, '4242');
  assert.equal(engReloaded.sessionId, eng.sessionId);
  assert.equal(mem.getDb().rooms['4242'].players[eng.sessionId].isConnected, true);
  assert.equal(mem.getDb().rooms['4242'].players[eng.sessionId].score, 25);

  // leaveRoom in lobby awaits onDisconnect().cancel() before removing node (no zombie node!)
  await engReloaded.commitHostBundle('4242', { metaPatch: { phase: 'lobby', round: 0 } });
  await engReloaded.leaveRoom('4242', engReloaded.sessionId, { gameType: 'phase10', removeIfLobby: true });
  assert.equal(mem.getDisconnectOpsCount(), 0);
  mem.setConnected(false);
  assert.equal(Boolean(mem.getDb().rooms['4242'].players && mem.getDb().rooms['4242'].players[eng.sessionId]), false);

  eng.destroy();
  engReloaded.destroy();
});

test('FirebaseRealtimeEngine exposes 4-state health copy and idempotent offline ActionQueue recovery', async () => {
  const mem = createMemoryRtdbAdapter();
  const storage = createInMemoryStorage();
  const eng = new FirebaseRealtimeEngine({
    gameType: 'atrash',
    storage,
    backoffSchedule: [5, 10],
    weakRttMs: 20,
    testAdapter: async () => ({ db: mem.db, ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } } })
  });

  await eng.init('atrash');
  assert.equal(eng.getConnectionHealth().state, 'connected');
  assert.equal(eng.getConnectionHealth().label, 'متصل ومزامن');

  await eng.createRoom({ gameType: 'atrash', hostName: 'Host', roomCode: '7777' });

  // 1. Reconnecting state when socket disconnects while browser is online
  mem.setConnected(false);
  assert.equal(eng.getConnectionHealth().state, 'reconnecting');
  assert.equal(eng.getConnectionHealth().label, 'جاري إعادة الاتصال بالغرفة...');

  // 2. Offline state when browser is offline
  eng._navigatorOnline = false;
  eng._evaluateConnectionHealth();
  assert.equal(eng.getConnectionHealth().state, 'offline');
  assert.equal(eng.getConnectionHealth().label, 'غير متصل بالإنترنت');

  // Queue idempotent action offline + verify duplicate idempotencyKey deduplicates
  const q1 = await eng.submitGameAction('7777', {
    type: 'vote',
    round: 1,
    phase: 'vote',
    idempotencyKey: 'r1_vote_u1',
    payload: { to: 'u2' }
  });
  const qDup = await eng.submitGameAction('7777', {
    type: 'vote',
    round: 1,
    phase: 'vote',
    idempotencyKey: 'r1_vote_u1',
    payload: { to: 'u2' }
  });
  assert.equal(q1.queued, true);
  assert.equal(q1.offline, true);
  assert.equal(qDup.queued, false);
  assert.equal(qDup.deduplicated, true);

  // 3. Reconnect -> transient write failure triggers backoff & flushes exactly 1 action with idempotencyKey
  eng._navigatorOnline = true;
  mem.failNextWrites(1);
  mem.setConnected(true);
  await new Promise((r) => setTimeout(r, 40));

  const actions = mem.getDb().rooms['7777'].actions;
  assert.ok(actions && actions.r1_vote_u1, 'queued action flushed automatically');
  assert.equal(actions.r1_vote_u1.idempotencyKey, 'r1_vote_u1');
  assert.equal(Object.keys(actions).length, 1);

  // 4. Weak state reported when RTT exceeds threshold
  eng._lastWriteRttMs = 5000;
  const weakHealth = eng._evaluateConnectionHealth();
  assert.equal(weakHealth.state, 'weak');
  assert.equal(weakHealth.label, 'الاتصال ضعيف — جاري المزامنة');

  eng.destroy();
});

test('FirebaseRealtimeEngine runs sendHeartbeatNow, presenceCheckIntervalMs liveness, onPresenceUpdate/onRoomUpdate, local-offline flip, and cleans up all timers', async () => {
  const mem = createMemoryRtdbAdapter();
  const hostEng = new FirebaseRealtimeEngine({
    gameType: 'phase10',
    storage: createInMemoryStorage(),
    heartbeatIntervalMs: 40,
    staleThresholdMs: 120,
    presenceCheckIntervalMs: 30,
    testAdapter: async () => ({ db: mem.db, ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } } })
  });
  const guestEng = new FirebaseRealtimeEngine({
    gameType: 'phase10',
    storage: createInMemoryStorage(),
    heartbeatIntervalMs: 40,
    staleThresholdMs: 120,
    presenceCheckIntervalMs: 30,
    testAdapter: async () => ({ db: mem.db, ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } } })
  });

  await hostEng.init('phase10');
  await hostEng.createRoom({ gameType: 'phase10', hostName: 'Host', roomCode: '8888' });
  await guestEng.init('phase10');
  await guestEng.joinRoom({ gameType: 'phase10', roomCode: '8888', playerName: 'Guest' });

  // 1. Periodic heartbeat advances host lastSeen & in-flight guard skips overlapping writes
  const seen1 = mem.getDb().rooms['8888'].players[hostEng.sessionId].lastSeen;
  await new Promise((r) => setTimeout(r, 75));
  const seen2 = mem.getDb().rooms['8888'].players[hostEng.sessionId].lastSeen;
  assert.ok(seen2 > seen1, `Expected heartbeat to advance lastSeen (${seen1} -> ${seen2})`);

  hostEng._heartbeatInFlight = true;
  assert.equal(await hostEng.sendHeartbeatNow(), false, 'Expected concurrent sendHeartbeatNow to skip while in-flight');
  hostEng._heartbeatInFlight = false;
  assert.equal(await hostEng.sendHeartbeatNow(), true);

  // 2. Heartbeat pauses when browser is offline
  hostEng._navigatorOnline = false;
  hostEng._evaluateConnectionHealth();
  const seenPaused = mem.getDb().rooms['8888'].players[hostEng.sessionId].lastSeen;
  await new Promise((r) => setTimeout(r, 65));
  assert.equal(mem.getDb().rooms['8888'].players[hostEng.sessionId].lastSeen, seenPaused);

  // Resume online + trigger immediate reconnect heartbeat via .info/connected transition
  hostEng._navigatorOnline = true;
  mem.setConnected(false);
  assert.equal(mem.getDb().rooms['8888'].players[hostEng.sessionId].isConnected, false);
  mem.setConnected(true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(mem.getDb().rooms['8888'].players[hostEng.sessionId].isConnected, true);

  // 3. Stale liveness loop detects silent guest drop once across onPresenceUpdate & onRoomUpdate, then auto-recovers
  const presenceEvents = [];
  const presenceUpdates = [];
  const roomUpdates = [];
  const playersEmitStates = [];
  let lastPlayersMap = null;
  let sub = hostEng.subscribeRoom('8888', hostEng.sessionId, {
    onPlayers(players) {
      lastPlayersMap = players;
      const gp = players && players[guestEng.sessionId];
      if (gp) playersEmitStates.push(gp.isOnline);
    },
    onPresenceChange(players, evalRes) {
      const g = players && players[guestEng.sessionId];
      if (g) presenceEvents.push({ isOnline: g.isOnline, isStale: g.isStale, offlineCount: evalRes && evalRes.offlineCount });
    },
    onPresenceUpdate(evaluatedPlayers, evalMeta) {
      const g = evaluatedPlayers && evaluatedPlayers[guestEng.sessionId];
      if (g) presenceUpdates.push({ isOnline: g.isOnline, reason: evalMeta && evalMeta.reason, offlineCount: evalMeta && evalMeta.offlineCount });
    },
    onRoomUpdate(roomData, meta) {
      if (meta && meta.changedKey === 'players') {
        const g = roomData && roomData.players && roomData.players[guestEng.sessionId];
        if (g) roomUpdates.push({ isOnline: g.isOnline, reason: meta.reason, metaCode: roomData.meta && roomData.meta.roomCode });
      }
    }
  });

  // Pause both heartbeats without marking host locally offline so only guest ages past 120ms staleThresholdMs
  guestEng._clearPresenceHandles(false);
  hostEng._clearPresenceHandles(false);
  assert.equal(mem.getDb().rooms['8888'].players[guestEng.sessionId].isConnected, true);

  const countBeforeStale = presenceEvents.length;
  const updatesBeforeStale = presenceUpdates.length;
  const roomBeforeStale = roomUpdates.length;
  const playersBeforeStale = playersEmitStates.length;
  await new Promise((r) => setTimeout(r, 190));

  assert.equal(lastPlayersMap[guestEng.sessionId].isOnline, false, 'Evaluated guest isOnline must flip to false');
  assert.equal(lastPlayersMap[guestEng.sessionId].isStale, true, 'Silent stale guest must set isStale=true');
  assert.equal(hostEng.isPlayerOnline(lastPlayersMap[guestEng.sessionId], guestEng.sessionId), false);
  assert.equal(presenceEvents.length - countBeforeStale, 1, 'Expected exactly 1 onPresenceChange emit on stale flip');
  assert.equal(presenceUpdates.length - updatesBeforeStale, 1, 'Expected exactly 1 onPresenceUpdate emit on stale flip');
  assert.equal(roomUpdates.length - roomBeforeStale, 1, 'Expected exactly 1 onRoomUpdate emit on stale flip');
  assert.equal(roomUpdates[roomUpdates.length - 1].reason, 'liveness');
  assert.equal(playersEmitStates.length - playersBeforeStale, 1, 'Expected exactly 1 onPlayers emit on stale flip');

  // Additional liveness ticks must not spam duplicate unchanged emissions
  const settledEvents = presenceEvents.length;
  const settledUpdates = presenceUpdates.length;
  await new Promise((r) => setTimeout(r, 95));
  assert.equal(presenceEvents.length, settledEvents, 'Unchanged Offline state should not emit redundantly');
  assert.equal(presenceUpdates.length, settledUpdates, 'Unchanged Offline state should not re-trigger onPresenceUpdate');

  // Guest recovers with a fresh sendHeartbeatNow -> automatically flips back to Online
  hostEng.configurePresence('8888', hostEng.sessionId);
  await guestEng.sendHeartbeatNow();
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(lastPlayersMap[guestEng.sessionId].isOnline, true, 'Guest must auto-flip back to Online after sendHeartbeatNow');
  assert.equal(lastPlayersMap[guestEng.sessionId].isStale, false);

  // Immediate local-offline self-flip propagates with zero delay before stale timeout expires
  hostEng._navigatorOnline = false;
  hostEng._evaluateConnectionHealth();
  assert.equal(lastPlayersMap[hostEng.sessionId].isOnline, false, 'Local player must flip to Offline immediately');
  assert.equal(lastPlayersMap[hostEng.sessionId].isLocalOffline, true);
  assert.equal(hostEng.isPlayerOnline(lastPlayersMap[hostEng.sessionId], hostEng.sessionId), false);

  hostEng._navigatorOnline = true;
  hostEng._evaluateConnectionHealth();
  assert.equal(lastPlayersMap[hostEng.sessionId].isOnline, true, 'Local player must restore Online immediately');
  assert.equal(lastPlayersMap[hostEng.sessionId].isLocalOffline, false);

  // 4. Switching rooms / leaveRoom / destroy leave zero active timers & zero evaluators
  assert.ok(hostEng.getActiveTimerCount() > 0);
  assert.equal(hostEng._roomPresenceEvaluators.size, 1);
  sub.unsubscribe();
  assert.equal(hostEng._roomPresenceEvaluators.size, 0);
  await hostEng.createRoom({ gameType: 'phase10', hostName: 'Host', roomCode: '8889' });
  const sub2 = hostEng.subscribeRoom('8889', hostEng.sessionId, {});
  assert.ok(hostEng.getActiveTimerCount() <= 2, `Expected no leaked timers across room switch, got ${hostEng.getActiveTimerCount()}`);

  sub2.unsubscribe();
  await hostEng.leaveRoom('8889', hostEng.sessionId, { gameType: 'phase10' });
  assert.equal(hostEng.getActiveTimerCount(), 0, 'Expected zero timers after leaveRoom');
  assert.equal(hostEng._roomPresenceEvaluators.size, 0, 'Expected zero evaluators after leaveRoom');

  hostEng.destroy();
  guestEng.destroy();
  assert.equal(hostEng.getActiveTimerCount(), 0);
  assert.equal(guestEng.getActiveTimerCount(), 0);
  assert.equal(hostEng._roomPresenceEvaluators.size, 0);
  assert.equal(guestEng._roomPresenceEvaluators.size, 0);
});


test('verified requests and resume restore stale Firebase presence, never a disconnected or departed seat', async t => {
  const { verifiedMatch } = await import('../js/verified-match.mjs');
  const mem = createMemoryRtdbAdapter();
  const eng = new FirebaseRealtimeEngine({
    gameType: 'eqlib7', storage: createInMemoryStorage(),
    testAdapter: async () => ({ db: mem.db, ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } } })
  });
  await eng.init('eqlib7');
  await eng.createRoom({ gameType: 'eqlib7', hostName: 'Host', roomCode: '8888' });
  eng._clearPresenceHandles(false);
  const uid = eng.sessionId;
  const player = () => mem.getDb().rooms['8888'].players[uid];
  const online = () => require('../js/firebase-helpers.js').evaluateRoomPresence(
    { [uid]: player() }, Date.now(), 15000).players[uid].isOnline;
  const stale = () => { player().lastSeen = Date.now() - 16000; assert.equal(online(), false); };
  const doc = new EventTarget(), win = new EventTarget();
  let notify, requests = 0, reply = () => ({ data: { rev: 1, phase: 'play', me: 1, wait: {p: 1} } });
  const db = {
    auth: { getSession: async () => ({ data: { session: {} } }) },
    functions: { invoke: async () => ({ data: { room: 'match' } }) },
    channel: () => ({ on(_, filter, fn) { notify = fn; return this; }, subscribe() {} }), removeChannel() {},
    rpc: name => { requests++; return { abortSignal: async () => name==='gamiez_here' ? {data:true} : reply() }; }
  };
  Object.assign(win, {
    GamiezFirebase: { getEngine: () => eng }, MARSAD_CONFIG: {},
    firebase: { auth: () => ({ currentUser: { uid, getIdToken: async () => 'test' } }) },
    supabase: { createClient: () => db }
  });
  for (const [key, value] of Object.entries({ window: win, document: doc, localStorage: { getItem: () => uid } })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const match = verifiedMatch({ render() {}, notice: assert.fail });
  t.after(() => { match.stop(); eng.destroy(); });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  stale();
  match.join('8888', uid, 1, 'eqlib7');
  await flush();
  assert.ok(online(), 'state RPC');
  stale();
  const beforePing = requests;
  await notify({new:{rev:1}});
  assert.equal(requests, beforePing);
  await notify({new:{rev:1, ping:1}});
  await flush();
  assert.ok(online(), 'an active client rebuts a false report');
  assert.equal(requests, beforePing+1);
  const normal = db.rpc;
  let attempts = 0;
  db.rpc = name => {
    assert.equal(name,'gamiez_here');
    return {abortSignal: async () => {
      attempts++;
      if (attempts === 1) throw Error('lost');
      if (attempts === 2) return {error:'timeout'};
      return {data:true};
    }};
  };
  stale();
  await notify({new:{rev:1, ping:1}});
  await new Promise(resolve => setTimeout(resolve,1750));
  assert.equal(attempts,3);
  assert.ok(online(), 'third reply refreshed presence');
  db.rpc = normal;
  stale();
  await match.move({ kind: 'hit' });
  assert.ok(online(), 'successful move');
  stale();
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(online(), false);
  doc.hidden = false;
  for (const event of ['visibilitychange', 'focus', 'online']) {
    stale();
    const before = requests;
    (event === 'visibilitychange' ? doc : win).dispatchEvent(new Event(event));
    assert.ok(online(), event+' immediate, before state response');
    await flush();
    if (event === 'focus') assert.equal(requests, before);
  }
  mem.setConnected(false);
  stale();
  await match.move({ kind: 'hit' });
  win.dispatchEvent(new Event('focus'));
  assert.equal(online(), false);
  mem.setConnected(true);
  await flush();
  eng._clearPresenceHandles(false);
  let finish;
  reply = () => new Promise(resolve => { finish = resolve; });
  const pending = match.move({ kind: 'hit' });
  match.stop();
  stale();
  finish({ data: { rev: 2 } });
  await pending;
  win.dispatchEvent(new Event('focus'));
  assert.equal(online(), false);
});

test('a hung heartbeat retries at 4s and a late write cannot release its successor', async t => {
  const mem = createMemoryRtdbAdapter();
  const eng = new FirebaseRealtimeEngine({
    gameType: 'eqlib7', storage: createInMemoryStorage(),
    testAdapter: async () => ({ db: mem.db, ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } } })
  });
  await eng.init('eqlib7');
  t.after(() => eng.destroy());
  await eng.createRoom({gameType:'eqlib7', roomCode:'8888', hostName:'Host'});
  await new Promise(resolve => setImmediate(resolve));
  eng._clearPresenceHandles(false);
  t.mock.timers.enable({apis:['setTimeout']});
  const ref = mem.db.ref;
  const writes = [];
  mem.db.ref = path => ({
    update: patch => new Promise(resolve => writes.push(() => resolve(ref(path).update(patch))))
  });
  const first = eng.sendHeartbeatNow();
  t.mock.timers.tick(3999);
  assert.equal(writes.length, 1);
  t.mock.timers.tick(1);
  assert.equal(await first, false);
  assert.equal(writes.length, 2);
  writes[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await eng.sendHeartbeatNow(), false);
  assert.equal(writes.length, 2);
  writes[1]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(eng._heartbeatInFlight, false);
  const final = eng.sendHeartbeatNow();
  mem.setConnected(false);
  t.mock.timers.tick(4000);
  assert.equal(await final, false);
  assert.equal(writes.length, 3);
});

// Simulate transport failures for every verified adapter. Game legality is
// tested separately against the PostgreSQL referee.
for(const [type,kind] of Object.entries({
  eqlib7:'hit',gold:'build',moon:'place',phase10:'draw',phase20:'draw',
  village:'dayVote',marsad:'guess',huroof:'press',atrash:'answer',aila:'buzz',
  khalia:'pick',domino:'play',muamara:'vote','dmaghna-wahda':'guess',kelma:'draw',liarsbar:'liar'
})) test(type+' shows slow confirmation, fences taps, and cancels a superseded automatic transition', async t => {
  const { verifiedMatch } = await import('../js/verified-match.mjs');
  t.mock.timers.enable({apis:['setTimeout']});
  t.after(()=>match.stop());
  const status={hidden:true}, uid='me', calls=[], events=[];
  const win=new EventTarget(), doc=new EventTarget();
  let offline=false, notify, finish, projection={rev:1,me:1,phase:'play',wait:{p:1}};
  const db={
    auth:{getSession:async()=>({data:{session:{}}})},
    functions:{invoke:async()=>({data:{room:'test'}})},
    channel:()=>({on(_,filter,fn){notify=fn;return this},subscribe(){}}),removeChannel(){},
    rpc(name,args){
      calls.push([name,args.cmd?.kind]);
      return {abortSignal:()=>name==='gamiez_state'?(offline?{error:{message:'lost'}}:{data:projection}):new Promise(resolve=>{finish=resolve})};
    }
  };
  Object.assign(win,{
    CustomEvent, MARSAD_CONFIG:{}, supabase:{createClient:()=>db},
    firebase:{auth:()=>({currentUser:{uid,getIdToken:async()=>'test'}})},
    GamiezFirebase:{getEngine:()=>({}),isConnected:()=>true}
  });
  win.addEventListener('gamiez:move-error',e=>events.push(e.detail));
  for(const [key,value] of Object.entries({window:win,document:doc,localStorage:{getItem:()=>uid}})){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
  }
  const match=verifiedMatch({render(){},notice(){},confirming:on=>{status.hidden=!on}});
  match.join('1234',uid,1,type);
  await new Promise(setImmediate);
  const first=match.move({type,kind,rev:1});
  await match.move({type,kind,rev:1});
  assert.equal(calls.length,2);
  t.mock.timers.tick(1200);
  assert.equal(status.hidden,false);
  finish({data:{rev:2,me:1,phase:'play',deadline:2000,now:1000}});
  await first;
  assert.equal(status.hidden,true);
  t.mock.timers.tick(1500);
  assert.equal(calls.length,2);
  projection={...projection,rev:3};
  await notify({new:{rev:3}});
  t.mock.timers.tick(3000);
  await assert.rejects(match.move({type,kind,rev:1}),/stale/);
  assert.deepEqual(calls.map(x=>x[0]),['gamiez_state','gamiez_move','gamiez_state']);
  const rejected=match.move({type,kind,slot:2,i:0,rev:3});
  finish({error:{message:'illegal'}});
  await assert.rejects(rejected,/illegal/);
  assert.deepEqual(events,[{action:kind,automatic:false,expected:3,current:3,reason:'illegal'}]);
  assert.equal(calls.at(-1)[0],'gamiez_state');
  t.mock.timers.tick(1500);
  assert.equal(status.hidden,true);

  // Losing both replies must never resend a decision. A fresh state read
  // after reconnection allows the player to act again.
  offline=true;
  const lost=match.move({type,kind,rev:3});
  finish({error:{message:'lost'}});
  await assert.rejects(lost,/service/);
  const afterLoss=calls.length;
  await match.move({type,kind,rev:3});
  assert.equal(calls.length,afterLoss);
  offline=false;
  projection={...projection,rev:4};
  await notify({new:{rev:4}});
  const resumed=match.move({type,kind,rev:4});
  assert.equal(calls.length,afterLoss+2);
  finish({data:{...projection,rev:5}});
  await resumed;
});

test('verified lobby hides stale host controls locally and waits for confirmed promotion on reconnect', async t => {
  const {verifiedLobby}=await import('../js/verified-lobby.mjs');
  let connected=true, adapter, onConnection, view, banner, unknown, promote;
  const win=new EventTarget(), doc=new EventTarget();
  doc.body={
    classList:{toggle(_,flag){unknown=flag},remove(){unknown=false}},
    append(el){banner=el}
  };
  doc.createElement=()=>({setAttribute(){},remove(){banner=null}});
  let manager=true;
  const db={
    auth:{getSession:async()=>({data:{session:{}}})},
    functions:{invoke:async(_,args)=> {
      if(args.body.op==='moderate')await new Promise(resolve=>{promote=resolve});
      return {data:{room:'test'}};
    }},
    rpc:()=>({abortSignal:()=>({data:{phase:'play',players:[{},{}],manager,me:0,rev:2}})}),
    channel:()=>({on(){return this},subscribe(){}}),removeChannel(){}
  };
  Object.assign(win,{
    MARSAD_CONFIG:{},supabase:{createClient:()=>db},
    firebase:{auth:()=>({currentUser:{uid:'me',getIdToken:async()=>'test'}})},
    GamiezFirebase:{getEngine:()=>({}),isConnected:()=>connected,onConnectionChange:fn=>{onConnection=fn}},
    GamiezRoomBridge:{create(a){adapter=a;return {serverNow:()=>20000}}}
  });
  t.after(()=>adapter.onLeft());
  for(const [key,value] of Object.entries({window:win,document:doc,localStorage:{getItem:()=>'me'}})){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
  }
  const room=verifiedLobby({update:v=>{view=v},exit(){},notice(){}},()=>({gameType:'domino'}));
  const snapshot={sid:'me',roomCode:'1234',isHost:true,meta:{settings:{engine:'postgres-v1'},createdAt:1},
    publicState:{seats:['me','guest'],locked:true},players:{me:{lastSeen:19000},guest:{lastSeen:19000}}};
  adapter.onSnapshot(snapshot,{});
  await new Promise(setImmediate);
  assert.equal(view.host,true);
  connected=false;
  onConnection();
  assert.equal(view.host,false);
  assert.equal(unknown,true);
  assert.match(banner.textContent,/غير معروفة/);
  await assert.rejects(room.send({type:'kick'}),/manager/);
  manager=false;
  win.dispatchEvent(new Event('online'));
  await new Promise(setImmediate);
  connected=true;
  onConnection();
  await new Promise(setImmediate);
  assert.equal(unknown,false);
  assert.equal(view.host,false);
  assert.match(banner.textContent,/استلام الإدارة/);
  manager=true;
  promote();
  await new Promise(setImmediate);
  assert.equal(view.host,true);
  assert.equal(banner,null);
});
