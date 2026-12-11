/**
 * Pure, testable helpers for Firebase RTDB sync, server clock math,
 * idempotent action queues, host failover, XSS escaping, and Arabic text normalization.
 * Compatible with both browser globals (window.GamiezHelpers) and CommonJS (node --test).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GamiezHelpers = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * Escapes untrusted user text before any HTML interpolation.
   * Safe against XSS via player names, chat messages, category names, and logs.
   */
  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Recursively converts `undefined` object properties to `null` (or omits them cleanly)
   * because Firebase Realtime Database rejects `undefined` values.
   */
  function stripUndefined(value) {
    if (value === undefined) return null;
    if (value === null || typeof value !== 'object') {
      return typeof value === 'number' && !Number.isFinite(value) ? null : value;
    }
    if (Array.isArray(value)) {
      return value.map(function (item) {
        return item === undefined ? null : stripUndefined(item);
      });
    }
    var out = {};
    var keys = Object.keys(value);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (value[k] !== undefined) {
        out[k] = stripUndefined(value[k]);
      }
    }
    return out;
  }

  function sanitizeRtdbTree(value) {
    if (value === null || value === undefined || typeof value !== 'object') {
      return value;
    }
    if (value['.sv'] === 'timestamp') {
      return { '.sv': 'timestamp' };
    }
    if (Array.isArray(value)) {
      return value.map(function (item) {
        return sanitizeRtdbTree(item);
      });
    }
    var out = {};
    var keys = Object.keys(value);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!k) continue;
      var safeKey = k.replace(/[.#$\[\]\/]/g, '_');
      if (!safeKey) continue;
      out[safeKey] = sanitizeRtdbTree(value[k]);
    }
    return out;
  }

  function encodeRtdbState(obj) {
    var clean = stripUndefined(obj);
    if (clean === null || typeof clean !== 'object' || Array.isArray(clean)) {
      return clean;
    }
    if (Object.prototype.hasOwnProperty.call(clean, '_gzJson')) {
      delete clean._gzJson;
    }
    return Object.assign({}, sanitizeRtdbTree(clean), { _gzJson: JSON.stringify(clean) });
  }

  function decodeRtdbState(raw) {
    if (raw && typeof raw === 'object' && typeof raw._gzJson === 'string') {
      try {
        return JSON.parse(raw._gzJson);
      } catch (e) {
        return raw;
      }
    }
    return raw;
  }

  function sanitizeRoomCode(raw) {
    return String(raw || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6);
  }

  function generateRoomCode(len) {
    var length = Number(len) || 4;
    if (length === 4) {
      return String(1000 + Math.floor(Math.random() * 9000));
    }
    var out = '';
    for (var i = 0; i < length; i++) {
      out += String(Math.floor(Math.random() * 10));
    }
    return out;
  }

  function sanitizeSegment(raw, maxLen) {
    var clean = String(raw == null ? '' : raw)
      .replace(/[^A-Za-z0-9_-]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (!clean) clean = 'x';
    return maxLen ? clean.slice(0, maxLen) : clean;
  }

  /**
   * Computes estimated Firebase RTDB server timestamp in ms using `.info/serverTimeOffset`.
   */
  function computeServerNowMs(localNowMs, offsetMs) {
    var base = Number(localNowMs);
    var offset = Number(offsetMs);
    if (!Number.isFinite(base)) base = Date.now();
    if (!Number.isFinite(offset)) offset = 0;
    return base + offset;
  }

  /**
   * Computes dynamic remaining milliseconds from a synchronized `/rooms/{code}/timer` object.
   */
  function computeRemainingMs(timerObj, serverNowMs) {
    if (!timerObj || typeof timerObj !== 'object') return 0;
    var status = timerObj.status || 'idle';
    if (status === 'idle' || status === 'ended') return 0;
    if (status === 'paused') {
      return Math.max(0, Number(timerObj.pausedRemainingMs) || 0);
    }
    var endsAt = Number(timerObj.endsAt) || 0;
    var now = Number.isFinite(Number(serverNowMs)) ? Number(serverNowMs) : Date.now();
    return Math.max(0, endsAt - now);
  }

  /**
   * Builds a normalized `/rooms/{code}/timer` payload.
   */
  function buildTimerState(opts) {
    opts = opts || {};
    var status = opts.status || 'running';
    var durationMs = Math.max(0, Math.round(Number(opts.durationMs) || 0));
    var serverNowMs = Number.isFinite(Number(opts.serverNowMs))
      ? Number(opts.serverNowMs)
      : Date.now();
    var pausedRemainingMs = Math.max(0, Math.round(Number(opts.pausedRemainingMs) || 0));
    var startedAt = opts.startedAt !== undefined ? opts.startedAt : serverNowMs;
    var endsAt = status === 'running' && durationMs > 0 ? serverNowMs + durationMs : 0;
    return {
      phaseId: String(opts.phaseId || 'idle'),
      startedAt: startedAt,
      durationMs: durationMs,
      endsAt: endsAt,
      pausedRemainingMs: status === 'paused' ? pausedRemainingMs : 0,
      status: status
    };
  }

  /**
   * Builds deterministic idempotent action keys so retries or double-taps
   * cannot create duplicate votes, submissions, or turns.
   *
   * dedupeScope:
   * - 'phase': `r{round}_{phase}_{type}_{sid}` (strictly 1 write per phase & action type)
   * - 'step':  `r{round}_{phase}_s{step}_{type}_{sid}` (idempotent within a turn/seq step)
   * - 'unique': includes monotonic suffix for independent events like chat lines
   */
  function buildActionId(opts) {
    opts = opts || {};
    var round = Math.max(0, parseInt(opts.round, 10) || 0);
    var phase = sanitizeSegment(opts.phase || 'lobby', 24);
    var type = sanitizeSegment(opts.type || 'act', 24);
    var sid = sanitizeSegment(opts.playerSessionId || 'anon', 36);
    var scope = opts.dedupeScope || 'phase';
    if (scope === 'step') {
      var stepStr = opts.step !== undefined && opts.step !== null ? String(opts.step) : '0';
      var step = /^\d+$/.test(stepStr)
        ? String(Math.max(0, parseInt(stepStr, 10) || 0))
        : sanitizeSegment(stepStr, 24);
      return 'r' + round + '_' + phase + '_s' + step + '_' + type + '_' + sid;
    }
    if (scope === 'unique') {
      var nonce = sanitizeSegment(
        opts.nonce || (Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
        16
      );
      return 'r' + round + '_' + phase + '_' + type + '_' + sid + '_' + nonce;
    }
    return 'r' + round + '_' + phase + '_' + type + '_' + sid;
  }

  /**
   * Resilient FIFO action queue with idempotent deduplication and exponential backoff.
   */
  function ActionQueue(options) {
    options = options || {};
    this.queue = new Map();
    this.inFlightId = null;
    this.backoffSchedule = options.backoffSchedule || [400, 800, 1600, 3200];
    this.maxRetries = typeof options.maxRetries === 'number' ? options.maxRetries : 6;
    this.flushing = false;
    this.listeners = [];
  }

  ActionQueue.prototype.onChange = function (fn) {
    if (typeof fn === 'function') this.listeners.push(fn);
  };

  ActionQueue.prototype._emit = function () {
    var count = this.pendingCount();
    for (var i = 0; i < this.listeners.length; i++) {
      try {
        this.listeners[i](count);
      } catch (e) {}
    }
  };

  ActionQueue.prototype.isPending = function (actionId) {
    return this.inFlightId === actionId || this.queue.has(actionId);
  };

  ActionQueue.prototype.pendingCount = function () {
    return this.queue.size + (this.inFlightId && !this.queue.has(this.inFlightId) ? 1 : 0);
  };

  ActionQueue.prototype.enqueue = function (actionId, payload, enqueueOpts) {
    if (!actionId) throw new Error('ActionQueue.enqueue requires actionId');
    enqueueOpts = enqueueOpts || {};
    if (this.inFlightId === actionId) {
      return { queued: false, duplicate: true, actionId: actionId };
    }
    if (this.queue.has(actionId)) {
      if (enqueueOpts.replaceOnChange) {
        var existing = this.queue.get(actionId);
        var prevSig = JSON.stringify(existing && existing.payload);
        var nextSig = JSON.stringify(payload);
        if (prevSig !== nextSig) {
          existing.payload = payload;
          existing.enqueuedAt = Date.now();
          this._emit();
          return { queued: true, replaced: true, duplicate: false, actionId: actionId };
        }
      }
      return { queued: false, duplicate: true, actionId: actionId };
    }
    this.queue.set(actionId, {
      actionId: actionId,
      payload: payload,
      attempts: 0,
      enqueuedAt: Date.now()
    });
    this._emit();
    return { queued: true, duplicate: false, actionId: actionId };
  };

  ActionQueue.prototype.flush = async function (writeFn, sleepFn) {
    if (this.flushing) return { skipped: true };
    this.flushing = true;
    var wait =
      typeof sleepFn === 'function'
        ? sleepFn
        : function (ms) {
            return new Promise(function (resolve) {
              setTimeout(resolve, ms);
            });
          };
    var sent = 0;
    var failed = 0;
    try {
      while (this.queue.size > 0) {
        var firstKey = this.queue.keys().next().value;
        var entry = this.queue.get(firstKey);
        this.queue.delete(firstKey);
        this.inFlightId = firstKey;
        try {
          await writeFn(entry.actionId, entry.payload);
          this.inFlightId = null;
          sent++;
          this._emit();
        } catch (err) {
          this.inFlightId = null;
          entry.attempts += 1;
          if (entry.attempts <= this.maxRetries) {
            var idx = Math.min(entry.attempts - 1, this.backoffSchedule.length - 1);
            var delayMs = this.backoffSchedule[idx] || 1000;
            // Re-insert at front preserving FIFO order
            var rest = Array.from(this.queue.entries());
            this.queue.clear();
            this.queue.set(entry.actionId, entry);
            for (var r = 0; r < rest.length; r++) {
              this.queue.set(rest[r][0], rest[r][1]);
            }
            this._emit();
            if (err && err.fatal) {
              this.queue.delete(entry.actionId);
              failed++;
              this._emit();
              continue;
            }
            await wait(delayMs);
            // Break out if offline caller wants to pause retry loop
            if (err && err.stopFlush) break;
          } else {
            failed++;
            this._emit();
          }
        }
      }
      return { sent: sent, failed: failed, remaining: this.queue.size };
    } finally {
      this.inFlightId = null;
      this.flushing = false;
    }
  };

  ActionQueue.prototype.clear = function () {
    this.queue.clear();
    this.inFlightId = null;
    this._emit();
  };

  /**
   * Determines whether host failover should trigger based on presence & lastSeen age.
   */
  function shouldTriggerHostFailover(playersMap, currentHostId, serverNowMs, graceMs) {
    if (!playersMap || typeof playersMap !== 'object') return false;
    var grace = Number(graceMs) > 0 ? Number(graceMs) : 9000;
    var now = Number.isFinite(Number(serverNowMs)) ? Number(serverNowMs) : Date.now();
    if (!currentHostId || !playersMap[currentHostId]) return true;
    var host = playersMap[currentHostId];
    var lastSeen = Number(host.lastSeen) || 0;
    var age = now - lastSeen;
    if (host.isConnected === false && age >= grace) return true;
    if (lastSeen > 0 && age >= grace * 3) return true;
    return false;
  }

  /**
   * Deterministically picks the next connected player to assume host authority.
   * Ensures every client agrees on the exact same backup candidate in order.
   */
  function pickNextHostSessionId(playersMap, currentHostId, serverNowMs, staleMs) {
    if (!playersMap || typeof playersMap !== 'object') return null;
    var now = Number.isFinite(Number(serverNowMs)) ? Number(serverNowMs) : Date.now();
    var stale = Number(staleMs) > 0 ? Number(staleMs) : 35000;
    var keys = Object.keys(playersMap);
    var candidates = [];
    for (var i = 0; i < keys.length; i++) {
      var sid = keys[i];
      if (sid === currentHostId) continue;
      var p = playersMap[sid];
      if (!p || p.isConnected !== true) continue;
      var lastSeen = Number(p.lastSeen) || 0;
      if (lastSeen > 0 && now - lastSeen > stale) continue;
      candidates.push({
        sid: sid,
        turnOrder: typeof p.turnOrder === 'number' ? p.turnOrder : 9999,
        joinedAt: typeof p.joinedAt === 'number' ? p.joinedAt : 0
      });
    }
    candidates.sort(function (a, b) {
      if (a.turnOrder !== b.turnOrder) return a.turnOrder - b.turnOrder;
      if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
      return a.sid < b.sid ? -1 : a.sid > b.sid ? 1 : 0;
    });
    return candidates.length > 0 ? candidates[0].sid : null;
  }

  var PRESENCE_DEFAULTS = {
    heartbeatIntervalMs: 1000,
    staleThresholdMs: 15000,
    livenessCheckIntervalMs: 300,
    presenceCheckIntervalMs: 300
  };

  /**
   * Evaluates whether a single RTDB player record is currently Online using both
   * `isConnected` and `(serverNowMs - lastSeen) <= staleThresholdMs`.
   */
  function isPlayerOnline(player, serverNowMs, staleThresholdMs) {
    if (!player || typeof player !== 'object') return false;
    if (player.isConnected !== true) return false;
    if (player.lastSeen && typeof player.lastSeen === 'object' && player.lastSeen['.sv'] === 'timestamp') {
      return true;
    }
    var lastSeen = Number(player.lastSeen) || 0;
    if (lastSeen <= 0) return false;
    var now = Number.isFinite(Number(serverNowMs)) ? Number(serverNowMs) : Date.now();
    var threshold = Number(staleThresholdMs) > 0 ? Number(staleThresholdMs) : PRESENCE_DEFAULTS.staleThresholdMs;
    return now - lastSeen <= threshold;
  }

  /**
   * Evaluates every player in a room map, preserving all fields while updating
   * `isConnected`, `isOnline`, `rawIsConnected`, `isStale`, `isLocalOffline`,
   * and `presenceStatus`, plus a deterministic `signature` to avoid redundant UI re-renders.
   */
  function evaluateRoomPresence(playersMap, serverNowMs, staleThresholdMs, opts) {
    opts = opts || {};
    var src = playersMap && typeof playersMap === 'object' ? playersMap : {};
    var keys = Object.keys(src).sort();
    var players = {};
    var sigParts = [];
    var onlineCount = 0;
    var offlineCount = 0;

    for (var i = 0; i < keys.length; i++) {
      var sid = keys[i];
      var raw = src[sid];
      if (!raw || typeof raw !== 'object') continue;
      var rawConn = raw.isConnected === true;
      var isLocalOffline = Boolean(opts.localOffline && opts.localSessionId && sid === opts.localSessionId);
      var online = isLocalOffline ? false : isPlayerOnline(raw, serverNowMs, staleThresholdMs);
      players[sid] = Object.assign({}, raw, {
        isConnected: online,
        isOnline: online,
        rawIsConnected: rawConn,
        isStale: !isLocalOffline && rawConn && !online,
        isLocalOffline: isLocalOffline,
        presenceStatus: online ? 'online' : 'offline'
      });
      if (online) onlineCount++;
      else offlineCount++;
      sigParts.push(sid + ':' + (online ? '1' : '0'));
    }

    return {
      players: players,
      signature: sigParts.join('|'),
      onlineCount: onlineCount,
      offlineCount: offlineCount
    };
  }

  /**
   * Unified Arabic normalizer for clue validation (preserves Shefra semantics).
   * Do NOT apply to Kelma dictionary matching (which intentionally preserves exact FUS+EGY forms).
   */
  function normalizeArabic(str) {
    return String(str || '')
      .trim()
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه');
  }

  return {
    PRESENCE_DEFAULTS: PRESENCE_DEFAULTS,
    isPlayerOnline: isPlayerOnline,
    evaluateRoomPresence: evaluateRoomPresence,
    evaluatePlayersPresence: evaluateRoomPresence,
    esc: esc,
    stripUndefined: stripUndefined,
    sanitizeRtdbTree: sanitizeRtdbTree,
    encodeRtdbState: encodeRtdbState,
    decodeRtdbState: decodeRtdbState,
    sanitizeRoomCode: sanitizeRoomCode,
    generateRoomCode: generateRoomCode,
    sanitizeSegment: sanitizeSegment,
    computeServerNowMs: computeServerNowMs,
    computeRemainingMs: computeRemainingMs,
    buildTimerState: buildTimerState,
    buildActionId: buildActionId,
    ActionQueue: ActionQueue,
    shouldTriggerHostFailover: shouldTriggerHostFailover,
    pickNextHostSessionId: pickNextHostSessionId,
    normalizeArabic: normalizeArabic
  };
});
