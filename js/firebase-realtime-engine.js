/**
 * Gamiez FirebaseRealtimeEngine
 * Unified realtime transport, clock-offset sync, presence safety, idempotent offline queue,
 * connection health reporting, and session auto-rejoin layer for Firebase Realtime Database.
 *
 * Compatible with both browser globals (window.FirebaseRealtimeEngine) and Node CommonJS.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./firebase-helpers.js'));
  } else {
    root.FirebaseRealtimeEngine = factory(root.GamiezHelpers);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Helpers) {
  'use strict';

  if (!Helpers) {
    throw new Error('FirebaseRealtimeEngine requires js/firebase-helpers.js to be loaded first.');
  }

  var CONNECTION_LABELS = {
    connected: 'متصل ومزامن',
    weak: 'الاتصال ضعيف — جاري المزامنة',
    reconnecting: 'جاري إعادة الاتصال بالغرفة...',
    offline: 'غير متصل بالإنترنت'
  };

  function safeGet(storage, key) {
    try {
      return storage && typeof storage.getItem === 'function' ? storage.getItem(key) : null;
    } catch (e) {
      return null;
    }
  }

  function safeSet(storage, key, val) {
    try {
      if (storage && typeof storage.setItem === 'function') storage.setItem(key, String(val));
    } catch (e) {}
  }

  function safeRemove(storage, key) {
    try {
      if (storage && typeof storage.removeItem === 'function') storage.removeItem(key);
    } catch (e) {}
  }

  function getGlobalStorages(customStorage) {
    if (customStorage) {
      return { local: customStorage, session: customStorage };
    }
    var ls = null;
    var ss = null;
    try {
      if (typeof localStorage !== 'undefined') ls = localStorage;
    } catch (e) {}
    try {
      if (typeof sessionStorage !== 'undefined') ss = sessionStorage;
    } catch (e) {}
    return { local: ls, session: ss };
  }

  function isNavOnlineNow() {
    try {
      return typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
    } catch (e) {
      return true;
    }
  }

  function cloneVal(v) {
    if (v === null || v === undefined || typeof v !== 'object') return v;
    return JSON.parse(JSON.stringify(v));
  }

  class FirebaseRealtimeEngine {
    constructor(options) {
      options = options || {};
      var globalCfg = (typeof globalThis !== 'undefined' && globalThis.GAMIEZ_FIREBASE_CONFIG) || {};
      var overrideCfg = (typeof globalThis !== 'undefined' && globalThis.__GAMIEZ_FIREBASE_OVERRIDE__) || {};
      this.config = Object.assign(
        { databaseURL: 'https://village-gamez-default-rtdb.firebaseio.com' },
        globalCfg,
        overrideCfg,
        options.config || {}
      );
      this._gameType = String(options.gameType || 'platform');
      this._storagePrefix = String(options.storagePrefix || 'gamiez');
      this._storages = getGlobalStorages(options.storage);
      this._testAdapter = options.testAdapter || null;
      this._weakRttMs = Number(options.weakRttMs) > 0 ? Number(options.weakRttMs) : 2500;
      this._queueWarnMs = Number(options.queueWarnMs) > 0 ? Number(options.queueWarnMs) : 2000;
      this._sessionTtlMs = Number(options.sessionTtlMs) > 0 ? Number(options.sessionTtlMs) : 43200000;
      this._heartbeatIntervalMs =
        Number(options.heartbeatIntervalMs) > 0
          ? Number(options.heartbeatIntervalMs)
          : Helpers.PRESENCE_DEFAULTS.heartbeatIntervalMs;
      this._staleThresholdMs =
        Number(options.staleThresholdMs) > 0
          ? Number(options.staleThresholdMs)
          : Helpers.PRESENCE_DEFAULTS.staleThresholdMs;
      var checkMs =
        Number(options.presenceCheckIntervalMs) > 0
          ? Number(options.presenceCheckIntervalMs)
          : Number(options.livenessCheckIntervalMs) > 0
            ? Number(options.livenessCheckIntervalMs)
            : Helpers.PRESENCE_DEFAULTS.presenceCheckIntervalMs;
      this._livenessCheckIntervalMs = checkMs;
      this._presenceCheckIntervalMs = checkMs;

      this._initialized = false;
      this._initPromise = null;
      this._db = null;
      this._ServerValue = { TIMESTAMP: { '.sv': 'timestamp' } };
      this._isMock = false;
      this._mySid = null;
      this._serverTimeOffsetMs = 0;
      this._socketConnected = false;
      this._navigatorOnline = isNavOnlineNow();
      this._lastLocalOffline = !this._navigatorOnline || !this._socketConnected;
      this._connectionState = this._navigatorOnline ? 'reconnecting' : 'offline';
      this._connectionDetail = CONNECTION_LABELS[this._connectionState];
      this._activeRoomCode = null;
      this._activePlayerSid = null;
      this._presenceHandles = [];
      this._heartbeatTimer = null;
      this._heartbeatInFlight = false;
      this._roomLivenessTimers = new Set();
      this._roomPresenceEvaluators = new Set();
      this._weakCheckTimer = null;
      this._wakeLock = null;
      this._offlineSinceMs = 0;
      this._lastWriteRttMs = 0;
      this._firstPendingAtMs = 0;
      this._reconnectCallbacks = [];
      this._healthListeners = [];
      this._domListeners = [];
      this._infoRefs = [];

      this._actionQueue = new Helpers.ActionQueue({
        backoffSchedule: options.backoffSchedule || [400, 800, 1600, 3200],
        maxRetries: typeof options.maxRetries === 'number' ? options.maxRetries : 6
      });
      var self = this;
      this._actionQueue.onChange(function (count) {
        if (count > 0 && !self._firstPendingAtMs) self._firstPendingAtMs = Date.now();
        if (count === 0) self._firstPendingAtMs = 0;
        self._persistPendingQueue();
        self._evaluateConnectionHealth();
      });
    }

    get sessionId() {
      return this.getSessionId();
    }

    get roomCode() {
      return this._activeRoomCode || '';
    }

    getSessionId() {
      return this._mySid || this.resolveSessionId(this._gameType);
    }

    getRoomCode() {
      return this._activeRoomCode || '';
    }

    getServerTimeOffsetMs() {
      return this._serverTimeOffsetMs;
    }

    getEstimatedServerNowMs() {
      return Helpers.computeServerNowMs(Date.now(), this._serverTimeOffsetMs);
    }

    serverNow() {
      return this.getEstimatedServerNowMs();
    }

    serverTimestamp() {
      return this._ServerValue.TIMESTAMP;
    }

    isConnected() {
      return this._socketConnected && this._navigatorOnline;
    }

    resolveSessionId(gameType) {
      var gt = gameType || this._gameType;
      if (typeof globalThis !== 'undefined' && globalThis.__GAMIEZ_TEST_SID__) {
        this._mySid = String(globalThis.__GAMIEZ_TEST_SID__);
        return this._mySid;
      }
      var key = this._storagePrefix + '_sid_' + gt;
      var existing =
        safeGet(this._storages.session, key) ||
        safeGet(this._storages.local, key);
      var sid =
        existing ||
        'g_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
      safeSet(this._storages.session, key, sid);
      safeSet(this._storages.local, key, sid);
      this._mySid = sid;
      return sid;
    }

    persistSessionId(gameType, sid) {
      var gt = gameType || this._gameType;
      var key = this._storagePrefix + '_sid_' + gt;
      safeSet(this._storages.session, key, sid);
      safeSet(this._storages.local, key, sid);
      this._mySid = sid;
      return sid;
    }

    // Re-bind identity after a sign-in that happened after init()
    // (e.g. player signed in from the in-game gate modal).
    syncAuthIdentity() {
      var g = typeof globalThis !== 'undefined' ? globalThis : {};
      var uid = g.GamiezAuth && typeof g.GamiezAuth.uid === 'function'
        ? g.GamiezAuth.uid() : null;
      if (uid && uid !== this._mySid) {
        this.persistSessionId(this._gameType, uid);
      }
      return this._mySid;
    }

    saveSession(data, gameType) {
      var gt = (data && data.gameType) || gameType || this._gameType;
      var key = this._storagePrefix + '_sess_' + gt;
      var payload = JSON.stringify(
        Object.assign({}, data, {
          gameType: gt,
          sessionId: this._mySid || this.resolveSessionId(gt),
          ts: Date.now()
        })
      );
      safeSet(this._storages.session, key, payload);
      safeSet(this._storages.local, key, payload);
    }

    loadSession(gameType) {
      var gt = gameType || this._gameType;
      var key = this._storagePrefix + '_sess_' + gt;
      var raw =
        safeGet(this._storages.session, key) ||
        safeGet(this._storages.local, key);
      if (!raw) return null;
      try {
        var parsed = JSON.parse(raw);
        if (!parsed || !parsed.roomCode) return null;
        if (Date.now() - Number(parsed.ts || 0) > this._sessionTtlMs) {
          this.clearSession(gt);
          return null;
        }
        return parsed;
      } catch (e) {
        return null;
      }
    }

    clearSession(gameType) {
      var gt = gameType || this._gameType;
      var key = this._storagePrefix + '_sess_' + gt;
      safeRemove(this._storages.session, key);
      safeRemove(this._storages.local, key);
    }

    _queueStorageKey(roomCode) {
      return this._storagePrefix + '_q_' + this._gameType + '_' + (roomCode || this._activeRoomCode || 'none');
    }

    _persistPendingQueue() {
      if (!this._activeRoomCode) return;
      var items = [];
      this._actionQueue.queue.forEach(function (entry) {
        items.push({ actionId: entry.actionId, payload: entry.payload });
      });
      var key = this._queueStorageKey(this._activeRoomCode);
      if (items.length === 0) safeRemove(this._storages.session, key);
      else safeSet(this._storages.session, key, JSON.stringify(items));
    }

    _restorePendingQueue(roomCode) {
      var key = this._queueStorageKey(roomCode);
      var raw = safeGet(this._storages.session, key);
      if (!raw) return 0;
      try {
        var arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return 0;
        var restored = 0;
        for (var i = 0; i < arr.length; i++) {
          var item = arr[i];
          if (item && item.actionId && item.payload) {
            var res = this._actionQueue.enqueue(item.actionId, item.payload);
            if (res.queued) restored++;
          }
        }
        return restored;
      } catch (e) {
        return 0;
      }
    }

    _clearPersistedQueue(roomCode) {
      safeRemove(this._storages.session, this._queueStorageKey(roomCode));
    }

    getConnectionHealth() {
      return {
        state: this._connectionState,
        label: CONNECTION_LABELS[this._connectionState] || CONNECTION_LABELS.connected,
        detail: this._connectionDetail || CONNECTION_LABELS[this._connectionState] || CONNECTION_LABELS.connected,
        socketConnected: this._socketConnected,
        online: this._navigatorOnline,
        pendingCount: this._actionQueue.pendingCount(),
        lastWriteRttMs: this._lastWriteRttMs
      };
    }

    onConnectionHealthChange(fn) {
      if (typeof fn === 'function') this._healthListeners.push(fn);
    }

    onReconnect(fn) {
      if (typeof fn === 'function') this._reconnectCallbacks.push(fn);
    }

    _isLocallyOffline() {
      return Boolean(!this._navigatorOnline || !this._socketConnected);
    }

    _notifyLocalPresenceEvaluators() {
      if (!this._roomPresenceEvaluators || !this._roomPresenceEvaluators.size) return;
      this._roomPresenceEvaluators.forEach(function (fn) {
        try {
          if (typeof fn === 'function') fn();
        } catch (e) {}
      });
    }

    _evaluateConnectionHealth() {
      var now = Date.now();
      var nextState = 'connected';
      var pendingCount = this._actionQueue.pendingCount();

      if (!this._navigatorOnline) {
        this._offlineSinceMs = this._offlineSinceMs || now;
        nextState = 'offline';
      } else if (!this._socketConnected) {
        this._offlineSinceMs = this._offlineSinceMs || now;
        nextState = 'reconnecting';
      } else {
        this._offlineSinceMs = 0;
        var queuedTooLong =
          pendingCount > 0 && this._firstPendingAtMs && now - this._firstPendingAtMs > this._queueWarnMs;
        if (queuedTooLong || this._lastWriteRttMs > this._weakRttMs || (this._actionQueue.flushing && pendingCount > 0)) {
          nextState = 'weak';
        } else {
          nextState = 'connected';
        }
      }

      var nextDetail = CONNECTION_LABELS[nextState] || CONNECTION_LABELS.connected;
      var changed = nextState !== this._connectionState || nextDetail !== this._connectionDetail;
      this._connectionState = nextState;
      this._connectionDetail = nextDetail;

      if (changed) {
        var health = this.getConnectionHealth();
        for (var i = 0; i < this._healthListeners.length; i++) {
          try {
            this._healthListeners[i](health);
          } catch (e) {}
        }
      }

      var localOffline = this._isLocallyOffline();
      if (localOffline !== this._lastLocalOffline) {
        this._lastLocalOffline = localOffline;
        this._notifyLocalPresenceEvaluators();
      }
      return this.getConnectionHealth();
    }

    async init(gameType) {
      if (gameType) this._gameType = String(gameType);
      if (this._initPromise) return this._initPromise;

      var self = this;
      this._mySid = this.resolveSessionId(this._gameType);

      this._initPromise = (async function () {
        var g = typeof globalThis !== 'undefined' ? globalThis : {};
        var testAdapterFn =
          typeof self._testAdapter === 'function'
            ? self._testAdapter
            : typeof g.__FIREBASE_TEST_ADAPTER__ === 'function'
            ? g.__FIREBASE_TEST_ADAPTER__
            : null;

        if (testAdapterFn) {
          var adapter = await testAdapterFn(self.config, self._gameType, self._mySid);
          self._db = adapter.db;
          self._ServerValue = adapter.ServerValue || { TIMESTAMP: { '.sv': 'timestamp' } };
          self._isMock = true;
          if (adapter.sid) self.persistSessionId(self._gameType, adapter.sid);
        } else {
          if (typeof g.firebase === 'undefined') {
            throw new Error('Firebase SDK failed to load.');
          }
          if (!g.firebase.apps || !g.firebase.apps.length) {
            g.firebase.initializeApp(self.config);
          }
          self._db = g.firebase.database();
          self._ServerValue = g.firebase.database.ServerValue;

          // Google-or-guest sign-in (via js/gamiez-auth.js): if a user
          // is already signed in (Google or anonymous guest), bind the
          // player identity to auth.uid so room rules (auth.uid === sid)
          // hold for both. Signed-out clients keep a local sid for
          // single-device modes only; the room bridge gates create/join
          // behind GamiezAuth.requireSignIn() (gate offers both options).
          // Presence/heartbeat/host-failover are uid-based and therefore
          // work identically for guests.
          if (self.config.apiKey && self.config.apiKey.indexOf('REPLACE_WITH_') !== 0 &&
              self.config.projectId && typeof g.firebase.auth === 'function') {
            try {
              var auth = g.firebase.auth();
              var user = await new Promise(function (resolve) {
                var done = false;
                var finish = function (u) { if (!done) { done = true; resolve(u || null); } };
                var unsub = auth.onAuthStateChanged(function (u) {
                  if (typeof unsub === 'function') unsub();
                  finish(u);
                }, function () { finish(null); });
                setTimeout(function () { finish(auth.currentUser); }, 5000);
              });
              if (user && user.uid) {
                self.persistSessionId(self._gameType, user.uid);
              }
            } catch (authErr) {
              console.warn('[FirebaseRealtimeEngine] Auth state unavailable:', authErr);
            }
          }
        }

        var offsetRef = self._db.ref('.info/serverTimeOffset');
        var onOffset = function (snap) {
          self._serverTimeOffsetMs = Number(snap && typeof snap.val === 'function' ? snap.val() : 0) || 0;
        };
        offsetRef.on('value', onOffset);
        self._infoRefs.push({ ref: offsetRef, evt: 'value', fn: onOffset });

        var connRef = self._db.ref('.info/connected');
        var onConn = function (snap) {
          var isConnected = Boolean(snap && typeof snap.val === 'function' ? snap.val() : false);
          var cameBack = !self._socketConnected && isConnected;
          self._socketConnected = isConnected;
          if (cameBack) {
            if (self._activeRoomCode && self._activePlayerSid) {
              self.configurePresence(self._activeRoomCode, self._activePlayerSid);
              self.flushPendingActions();
            }
            for (var i = 0; i < self._reconnectCallbacks.length; i++) {
              try {
                self._reconnectCallbacks[i]();
              } catch (e) {}
            }
          }
          self._evaluateConnectionHealth();
        };
        connRef.on('value', onConn);
        self._infoRefs.push({ ref: connRef, evt: 'value', fn: onConn });

        if (typeof g.addEventListener === 'function') {
          var onOnline = function () {
            self._navigatorOnline = isNavOnlineNow();
            if (typeof g.navigator !== 'undefined' && g.navigator.onLine === false) {
              self._navigatorOnline = true;
            }
            self.triggerReconnectRecovery();
          };
          var onOffline = function () {
            self._navigatorOnline = false;
            self._evaluateConnectionHealth();
          };
          g.addEventListener('online', onOnline);
          g.addEventListener('offline', onOffline);
          self._domListeners.push({ target: g, evt: 'online', fn: onOnline });
          self._domListeners.push({ target: g, evt: 'offline', fn: onOffline });
        }

        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          var onVis = function () {
            if (!document.hidden) {
              self._navigatorOnline = isNavOnlineNow();
              self.triggerReconnectRecovery();
            }
          };
          document.addEventListener('visibilitychange', onVis);
          self._domListeners.push({ target: document, evt: 'visibilitychange', fn: onVis });
        }

        if (!self._weakCheckTimer) {
          self._weakCheckTimer = setInterval(function () {
            self._navigatorOnline = isNavOnlineNow();
            self._evaluateConnectionHealth();
          }, 1000);
          if (self._weakCheckTimer.unref) self._weakCheckTimer.unref();
        }

        self._navigatorOnline = isNavOnlineNow();
        self._evaluateConnectionHealth();
        self._initialized = true;
        return {
          sid: self._mySid,
          sessionId: self._mySid,
          db: self._db,
          isMock: self._isMock,
          ServerValue: self._ServerValue
        };
      })();

      return this._initPromise;
    }

    isPlayerOnline(player, playerSid) {
      if (this._isLocallyOffline() && playerSid && (playerSid === this._activePlayerSid || playerSid === this._mySid)) {
        return false;
      }
      return Helpers.isPlayerOnline(player, this.getEstimatedServerNowMs(), this._staleThresholdMs);
    }

    evaluateRoomPresence(playersMap) {
      return Helpers.evaluateRoomPresence(playersMap, this.getEstimatedServerNowMs(), this._staleThresholdMs, {
        localSessionId: this._activePlayerSid || this._mySid,
        localOffline: this._isLocallyOffline()
      });
    }

    evaluatePlayersPresence(playersMap) {
      return this.evaluateRoomPresence(playersMap);
    }

    getActiveTimerCount() {
      return (this._heartbeatTimer ? 1 : 0) + (this._roomLivenessTimers ? this._roomLivenessTimers.size : 0);
    }

    _clearRoomLivenessTimers() {
      if (!this._roomLivenessTimers) return;
      this._roomLivenessTimers.forEach(function (t) {
        try { clearInterval(t); } catch (e) {}
      });
      this._roomLivenessTimers.clear();
    }

    async sendHeartbeatNow() {
      if (
        this._heartbeatInFlight ||
        !this._activeRoomCode ||
        !this._activePlayerSid ||
        !this._socketConnected ||
        !this._navigatorOnline ||
        !this._db
      ) {
        return false;
      }
      // RTDB writes cannot be aborted. A late completion must not release a newer beat.
      var beat = this._heartbeatInFlight = {};
      var timer, tStart = Date.now();
      try {
        var write = this._db.ref('rooms/' + this._activeRoomCode + '/players/' + this._activePlayerSid)
          .update({ isConnected: true, lastSeen: this._ServerValue.TIMESTAMP });
        var expired = new Promise(function (resolve) {
          timer = setTimeout(function () { resolve(beat); }, 4000);
        });
        var result = await Promise.race([write, expired]);
        if (this._heartbeatInFlight !== beat) return false;
        if (result === beat) {
          this._heartbeatInFlight = false;
          void this.sendHeartbeatNow();
          return false;
        }
        this._lastWriteRttMs = Date.now() - tStart;
        this._evaluateConnectionHealth();
        if (!this._sessRefreshAt || tStart - this._sessRefreshAt > 3600000) {
          this._sessRefreshAt = tStart;
          var sess = this.loadSession(this._gameType);
          if (sess && sess.roomCode === this._activeRoomCode) {
            this.saveSession(sess, this._gameType);
          }
        }
        return true;
      } catch (e) {
        return false;
      } finally {
        clearTimeout(timer);
        if (this._heartbeatInFlight === beat) this._heartbeatInFlight = false;
      }
    }

    sendHeartbeat() {
      return this.sendHeartbeatNow();
    }

    configurePresence(roomCode, sid) {
      this._clearPresenceHandles(false);
      if (!this._db || !roomCode || !sid) return;
      this._activeRoomCode = roomCode;
      this._activePlayerSid = sid;

      var playerRef = this._db.ref('rooms/' + roomCode + '/players/' + sid);
      var isConnRef = playerRef.child('isConnected');
      var lastSeenRef = playerRef.child('lastSeen');

      try {
        isConnRef.onDisconnect().set(false);
        lastSeenRef.onDisconnect().set(this._ServerValue.TIMESTAMP);
        this._presenceHandles.push(isConnRef, lastSeenRef);
      } catch (e) {}

      this.sendHeartbeatNow();

      var self = this;
      if (this._heartbeatTimer) clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = setInterval(function () {
        self.sendHeartbeatNow();
      }, this._heartbeatIntervalMs);
      if (this._heartbeatTimer.unref) this._heartbeatTimer.unref();

      this._requestWakeLock();
    }

    _clearPresenceHandles(cancelDisconnect) {
      if (this._heartbeatTimer) {
        clearInterval(this._heartbeatTimer);
        this._heartbeatTimer = null;
      }
      var cancels = [];
      if (cancelDisconnect && this._presenceHandles.length) {
        for (var i = 0; i < this._presenceHandles.length; i++) {
          try {
            var p = this._presenceHandles[i].onDisconnect().cancel();
            if (p && typeof p.then === 'function') cancels.push(p.catch(function () {}));
          } catch (e) {}
        }
      }
      this._presenceHandles = [];
      return cancels.length ? Promise.all(cancels) : Promise.resolve();
    }

    _requestWakeLock() {
      try {
        if (
          typeof navigator !== 'undefined' &&
          navigator.wakeLock &&
          typeof document !== 'undefined' &&
          !document.hidden &&
          this._activeRoomCode &&
          (!this._wakeLock || this._wakeLock.released)
        ) {
          var self = this;
          navigator.wakeLock
            .request('screen')
            .then(function (lock) {
              self._wakeLock = lock;
            })
            .catch(function () {});
        }
      } catch (e) {}
    }

    triggerReconnectRecovery() {
      try {
        if (this._db && typeof this._db.goOnline === 'function') {
          this._db.goOnline();
        }
      } catch (e) {}
      if (this._activeRoomCode && this._activePlayerSid) {
        this.configurePresence(this._activeRoomCode, this._activePlayerSid);
        this.flushPendingActions();
      }
      this._requestWakeLock();
      for (var i = 0; i < this._reconnectCallbacks.length; i++) {
        try {
          this._reconnectCallbacks[i]();
        } catch (e) {}
      }
      this._evaluateConnectionHealth();
    }

    computeRemainingTimer(timerObj) {
      var remainingMs = Helpers.computeRemainingMs(timerObj, this.getEstimatedServerNowMs());
      var durationMs = Math.max(0, Number(timerObj && timerObj.durationMs) || 0);
      var status = (timerObj && timerObj.status) || 'idle';
      return {
        phaseId: (timerObj && timerObj.phaseId) || 'idle',
        status: status,
        durationMs: durationMs,
        endsAt: Number(timerObj && timerObj.endsAt) || 0,
        remainingMs: remainingMs,
        remainingSec: Math.max(0, Math.ceil(remainingMs / 1000)),
        progress: durationMs > 0 ? Math.max(0, Math.min(1, remainingMs / durationMs)) : 0,
        expired: status === 'running' && remainingMs <= 0
      };
    }

    remainingMs(timerObj) {
      return this.computeRemainingTimer(timerObj).remainingMs;
    }

    async setPhaseTimer(roomCode, opts) {
      opts = opts || {};
      var code = Helpers.sanitizeRoomCode(roomCode || this._activeRoomCode);
      if (!code || !this._db) return null;
      var payload = Helpers.stripUndefined(
        Helpers.buildTimerState({
          phaseId: opts.phaseId || 'idle',
          durationMs: opts.durationMs || 0,
          status: opts.status || (Number(opts.durationMs) > 0 ? 'running' : 'idle'),
          pausedRemainingMs: opts.pausedRemainingMs || 0,
          serverNowMs: this.getEstimatedServerNowMs(),
          startedAt: this._ServerValue.TIMESTAMP
        })
      );
      await this._db.ref('rooms/' + code).update({
        timer: payload,
        'meta/updatedAt': this._ServerValue.TIMESTAMP
      });
      return payload;
    }

    async createRoom(opts) {
      opts = opts || {};
      await this.init(opts.gameType || this._gameType);
      var sid = this._mySid;
      var gameType = opts.gameType || this._gameType;
      var attempts = 0;
      var finalCode = null;
      var requested = opts.roomCode ? Helpers.sanitizeRoomCode(opts.roomCode) : '';

      while (attempts < 6) {
        attempts++;
        var candidate = attempts === 1 && requested ? requested :
          opts.roomCodeLength === 6 ? String(100000 + Math.floor(Math.random() * 900000)) : Helpers.generateRoomCode(4);
        var metaPayload = Helpers.stripUndefined({
          roomCode: candidate,
          gameType: gameType,
          phase: opts.initialPhase || 'lobby',
          round: Number(opts.initialRound || 0),
          hostSessionId: sid,
          createdAt: this._ServerValue.TIMESTAMP,
          updatedAt: this._ServerValue.TIMESTAMP,
          settings: opts.settings || {}
        });

        var tx = await this._db.ref('rooms/' + candidate + '/meta').transaction(function (cur) {
          if (cur && cur.roomCode) return undefined;
          return metaPayload;
        });

        if (tx && tx.committed) {
          finalCode = candidate;
          break;
        }
        if (requested && attempts === 1 && opts.strictCode) {
          throw new Error('كود الغرفة مستخدم بالفعل، جرّب كوداً آخر');
        }
      }

      if (!finalCode) {
        throw new Error('تعذّر إنشاء كود غرفة فريد، حاول مرة أخرى');
      }

      var now = this.getEstimatedServerNowMs();
      var playerRecord = Helpers.stripUndefined(
        Object.assign(
          {
            name: String(opts.hostName || 'المضيف').trim().slice(0, 24) || 'المضيف',
            avatar: opts.avatar || '',
            color: opts.color || '',
            isHost: true,
            isConnected: true,
            lastSeen: this._ServerValue.TIMESTAMP,
            score: 0,
            status: 'ready',
            turnOrder: 0,
            joinedAt: now
          },
          opts.extraPlayerFields || {}
        )
      );

      var timerPayload = Helpers.stripUndefined(
        opts.initialTimer ||
          Helpers.buildTimerState({
            phaseId: opts.initialPhase || 'lobby',
            durationMs: 0,
            serverNowMs: now,
            status: 'idle',
            startedAt: this._ServerValue.TIMESTAMP
          })
      );

      var bundle = {};
      bundle['timer'] = timerPayload;
      bundle['players/' + sid] = playerRecord;
      bundle['publicState'] = Helpers.encodeRtdbState(opts.initialPublicState || { ready: true });
      if (opts.initialHostState !== undefined) {
        bundle['hostState'] = {
          version: 1,
          updatedAt: this._ServerValue.TIMESTAMP,
          snapshot: JSON.stringify(opts.initialHostState)
        };
      }

      await this._db.ref('rooms/' + finalCode).update(bundle);
      this.configurePresence(finalCode, sid);
      this.saveSession(
        {
          roomCode: finalCode,
          isHost: true,
          playerName: playerRecord.name
        },
        gameType
      );
      return { roomCode: finalCode, sessionId: sid, playerSessionId: sid };
    }

    async joinRoom(opts) {
      opts = opts || {};
      await this.init(opts.gameType || this._gameType);
      var sid = this._mySid;
      var gameType = opts.gameType || this._gameType;
      var code = Helpers.sanitizeRoomCode(opts.roomCode);
      if (code.length < 4) throw new Error('أدخل كود غرفة صحيح');

      var metaSnap = await this._db.ref('rooms/' + code + '/meta').once('value');
      var meta = metaSnap.val();
      if (!meta || !meta.roomCode) {
        throw new Error('الغرفة غير موجودة أو انتهت');
      }
      if (meta.gameType && meta.gameType !== gameType) {
        throw new Error('هذا الكود خاص بلعبة أخرى (' + meta.gameType + ')');
      }

      var existingSnap = await this._db.ref('rooms/' + code + '/players/' + sid).once('value');
      var existing = existingSnap.val();

      if (existing) {
        var patch = {
          isConnected: true,
          lastSeen: this._ServerValue.TIMESTAMP
        };
        if (opts.playerName && String(opts.playerName).trim()) {
          patch.name = String(opts.playerName).trim().slice(0, 24);
        }
        await this._db.ref('rooms/' + code + '/players/' + sid).update(patch);
      } else {
        if (opts.reconnectOnly) {
          throw new Error('انتهت جلستك السابقة في هذه الغرفة');
        }
        var playersSnap = await this._db.ref('rooms/' + code + '/players').once('value');
        var allPlayers = playersSnap.val() || {};
        var maxOrder = -1;
        Object.keys(allPlayers).forEach(function (k) {
          var o = Number(allPlayers[k] && allPlayers[k].turnOrder);
          if (Number.isFinite(o) && o > maxOrder) maxOrder = o;
        });

        var now = this.getEstimatedServerNowMs();
        var cleanName = String(opts.playerName || 'لاعب').trim().slice(0, 24) || 'لاعب';
        var newPlayer = Helpers.stripUndefined(
          Object.assign(
            {
              name: cleanName,
              avatar: opts.avatar || '',
              color: opts.color || '',
              isHost: meta.hostSessionId === sid,
              isConnected: true,
              lastSeen: this._ServerValue.TIMESTAMP,
              score: 0,
              status: meta.phase === 'lobby' ? 'ready' : 'spectator',
              turnOrder: maxOrder + 1,
              joinedAt: now
            },
            opts.extraPlayerFields || {}
          )
        );
        await this._db.ref('rooms/' + code + '/players/' + sid).set(newPlayer);
      }

      this.configurePresence(code, sid);
      this._restorePendingQueue(code);
      this.saveSession(
        {
          roomCode: code,
          isHost: meta.hostSessionId === sid,
          playerName: String(opts.playerName || (existing && existing.name) || 'لاعب').trim()
        },
        gameType
      );
      if (this._socketConnected && this._navigatorOnline && this._actionQueue.pendingCount() > 0) {
        this.flushPendingActions();
      }

      return {
        roomCode: code,
        sessionId: sid,
        playerSessionId: sid,
        meta: meta,
        isHost: meta.hostSessionId === sid,
        isRejoin: Boolean(existing)
      };
    }

    async rejoinRoom(opts) {
      opts = opts || {};
      var gameType = opts.gameType || this._gameType;
      await this.init(gameType);
      var saved = this.loadSession(gameType);
      var targetCode = opts.roomCode ? Helpers.sanitizeRoomCode(opts.roomCode) : saved && saved.roomCode;
      if (!targetCode) {
        return { rejoined: false, reason: 'no_session' };
      }
      var res = await this.joinRoom({
        gameType: gameType,
        roomCode: targetCode,
        playerName: opts.playerName || (saved && saved.playerName) || 'لاعب',
        reconnectOnly: opts.reconnectOnly !== false
      });
      return Object.assign({ rejoined: true }, res);
    }

    subscribeRoom(roomCode, sid, handlers) {
      handlers = handlers || {};
      var base = 'rooms/' + roomCode;
      var listeners = [];
      var db = this._db;
      var self = this;
      var latestRawPlayers = null;
      var lastPresenceSig = '';
      var livenessTimer = null;
      var localEvalFn = null;
      var roomData = {
        roomCode: roomCode,
        meta: null,
        timer: null,
        players: {},
        rawPlayers: {},
        publicState: null,
        privateState: null,
        presence: null
      };

      function emitRoomUpdate(changedKey, reason) {
        if (typeof handlers.onRoomUpdate !== 'function') return;
        handlers.onRoomUpdate(Object.assign({}, roomData), {
          reason: reason,
          changedKey: changedKey,
          presenceSignature: lastPresenceSig
        });
      }

      function attach(subPath, cb, decodeState, roomKey) {
        if (typeof cb !== 'function' && typeof handlers.onRoomUpdate !== 'function') return;
        var r = db.ref(base + '/' + subPath);
        var wrapped = function (snap) {
          var val = snap ? snap.val() : null;
          var decoded = decodeState ? Helpers.decodeRtdbState(val) : val;
          if (roomKey) roomData[roomKey] = decoded;
          if (typeof cb === 'function') cb(decoded, snap);
          emitRoomUpdate(roomKey || subPath, 'snapshot');
        };
        r.on('value', wrapped);
        listeners.push({ ref: r, event: 'value', fn: wrapped });
      }

      attach('meta', handlers.onMeta, false, 'meta');
      attach('timer', handlers.onTimer, false, 'timer');

      if (
        typeof handlers.onPlayers === 'function' ||
        typeof handlers.onPresenceChange === 'function' ||
        typeof handlers.onPresenceUpdate === 'function' ||
        typeof handlers.onRoomUpdate === 'function'
      ) {
        var runPresenceEval = function (reason, snap) {
          if (!latestRawPlayers) return;
          var evalRes = self.evaluatePlayersPresence(latestRawPlayers);
          var isSnapshot = reason === 'snapshot';
          if (!isSnapshot && reason !== 'local_connection' && evalRes.signature === lastPresenceSig) return;
          lastPresenceSig = evalRes.signature;
          roomData.rawPlayers = latestRawPlayers;
          roomData.players = evalRes.players;
          roomData.presence = evalRes;
          var evalMeta = Object.assign({ reason: reason }, evalRes);
          if (typeof handlers.onPlayers === 'function') {
            handlers.onPlayers(evalRes.players, isSnapshot ? snap : null, latestRawPlayers);
          }
          if (typeof handlers.onPresenceChange === 'function') {
            handlers.onPresenceChange(evalRes.players, evalMeta);
          }
          if (typeof handlers.onPresenceUpdate === 'function') {
            handlers.onPresenceUpdate(evalRes.players, evalMeta);
          }
          emitRoomUpdate('players', reason);
        };

        var playersRef = db.ref(base + '/players');
        var onPlayersVal = function (snap) {
          var raw = snap ? snap.val() : null;
          latestRawPlayers = raw && typeof raw === 'object' ? raw : {};
          runPresenceEval('snapshot', snap);
        };
        playersRef.on('value', onPlayersVal);
        listeners.push({ ref: playersRef, event: 'value', fn: onPlayersVal });

        localEvalFn = function () {
          if (latestRawPlayers) runPresenceEval('local_connection', null);
        };
        self._roomPresenceEvaluators.add(localEvalFn);

        livenessTimer = setInterval(function () {
          runPresenceEval('liveness', null);
        }, self._presenceCheckIntervalMs);
        if (livenessTimer.unref) livenessTimer.unref();
        self._roomLivenessTimers.add(livenessTimer);
      }

      attach('publicState', handlers.onPublicState, true, 'publicState');
      attach('privateState/' + sid, handlers.onPrivateState, true, 'privateState');

      return {
        unsubscribe: function () {
          if (livenessTimer) {
            try { clearInterval(livenessTimer); } catch (e) {}
            self._roomLivenessTimers.delete(livenessTimer);
            livenessTimer = null;
          }
          if (localEvalFn) {
            self._roomPresenceEvaluators.delete(localEvalFn);
            localEvalFn = null;
          }
          latestRawPlayers = null;
          for (var i = 0; i < listeners.length; i++) {
            try {
              listeners[i].ref.off(listeners[i].event, listeners[i].fn);
            } catch (e) {}
          }
          listeners = [];
        }
      };
    }

    subscribeHostActions(roomCode, onAction) {
      var ref = this._db.ref('rooms/' + roomCode + '/actions');
      var seenSigs = new Map();

      function dispatch(snap) {
        if (!snap) return;
        var actionId = snap.key;
        var val = snap.val();
        if (!val || typeof val !== 'object') return;
        var sig = JSON.stringify({
          type: val.type,
          round: val.round,
          phase: val.phase,
          playerSessionId: val.playerSessionId,
          payload: val.payload,
          ts: val.timestamp
        });
        if (seenSigs.get(actionId) === sig) return;
        seenSigs.set(actionId, sig);
        if (seenSigs.size > 400) {
          var first = seenSigs.keys().next().value;
          seenSigs.delete(first);
        }
        try {
          onAction(val, actionId);
        } catch (err) {
          console.error('[FirebaseRealtimeEngine] host action error:', err);
        }
      }

      ref.on('child_added', dispatch);
      ref.on('child_changed', dispatch);

      return {
        unsubscribe: function () {
          try {
            ref.off('child_added', dispatch);
            ref.off('child_changed', dispatch);
          } catch (e) {}
          seenSigs.clear();
        }
      };
    }

    async readMeta(roomCode) {
      await this.init(this._gameType);
      var code = Helpers.sanitizeRoomCode(roomCode);
      if (!code) return null;
      var snap = await this._db.ref('rooms/' + code + '/meta').once('value');
      return snap.val();
    }

    async readHostState(roomCode) {
      var snap = await this._db.ref('rooms/' + roomCode + '/hostState').once('value');
      var val = snap.val();
      if (!val) return null;
      if (typeof val.snapshot === 'string') {
        try {
          return JSON.parse(val.snapshot);
        } catch (e) {
          return null;
        }
      }
      return val.snapshot || val;
    }

    async commitHostBundle(roomCode, bundle) {
      if (!this._db || !roomCode || !bundle) return;
      var t0 = Date.now();
      var updates = {};

      if (bundle.metaPatch && typeof bundle.metaPatch === 'object') {
        Object.keys(bundle.metaPatch).forEach(function (k) {
          if (bundle.metaPatch[k] !== undefined) {
            updates['meta/' + k] = Helpers.stripUndefined(bundle.metaPatch[k]);
          }
        });
        updates['meta/updatedAt'] = this._ServerValue.TIMESTAMP;
      }

      if (bundle.timer !== undefined) {
        updates['timer'] = Helpers.stripUndefined(bundle.timer);
      }

      if (bundle.playersPatch && typeof bundle.playersPatch === 'object') {
        Object.keys(bundle.playersPatch).forEach(function (pid) {
          var pPatch = bundle.playersPatch[pid];
          if (pPatch === null) {
            updates['players/' + pid] = null;
            return;
          }
          if (pPatch && typeof pPatch === 'object') {
            Object.keys(pPatch).forEach(function (field) {
              if (pPatch[field] !== undefined) {
                updates['players/' + pid + '/' + field] = Helpers.stripUndefined(pPatch[field]);
              }
            });
          }
        });
      }

      if (bundle.publicState !== undefined) {
        updates['publicState'] = Helpers.encodeRtdbState(bundle.publicState);
      }

      if (bundle.privateStates && typeof bundle.privateStates === 'object') {
        Object.keys(bundle.privateStates).forEach(function (pid) {
          updates['privateState/' + pid] =
            bundle.privateStates[pid] === null
              ? null
              : Helpers.encodeRtdbState(bundle.privateStates[pid]);
        });
      }

      if (bundle.hostState !== undefined) {
        updates['hostState'] = {
          version: Number(bundle.hostStateVersion || Date.now()),
          updatedAt: this._ServerValue.TIMESTAMP,
          snapshot: JSON.stringify(bundle.hostState)
        };
      }

      if (Array.isArray(bundle.clearActionIds)) {
        for (var i = 0; i < bundle.clearActionIds.length; i++) {
          var aid = bundle.clearActionIds[i];
          if (aid) updates['actions/' + aid] = null;
        }
      }

      if (Object.keys(updates).length === 0) return;
      await this._db.ref('rooms/' + roomCode).update(updates);
      this._lastWriteRttMs = Date.now() - t0;
      this._evaluateConnectionHealth();
    }

    async submitGameAction(roomCode, opts) {
      opts = opts || {};
      var targetRoom = Helpers.sanitizeRoomCode(roomCode || this._activeRoomCode);
      var key =
        opts.idempotencyKey ||
        opts.actionId ||
        Helpers.buildActionId({
          round: opts.round,
          phase: opts.phase,
          step: opts.step,
          type: opts.type,
          playerSessionId: opts.playerSessionId || this._mySid,
          dedupeScope: opts.dedupeScope || 'phase',
          nonce: opts.nonce
        });

      var record = {
        actionId: key,
        idempotencyKey: key,
        type: String(opts.type || 'act'),
        playerSessionId: String(opts.playerSessionId || this._mySid),
        round: Math.max(0, parseInt(opts.round, 10) || 0),
        phase: String(opts.phase || 'lobby'),
        payload: Helpers.stripUndefined(opts.payload || {}),
        clientCreatedAt: Date.now()
      };

      var enq = this._actionQueue.enqueue(key, record, {
        replaceOnChange: Boolean(opts.replaceOnChange)
      });
      if (enq.duplicate) {
        return { queued: false, deduplicated: true, actionId: key, idempotencyKey: key };
      }

      if (!this._socketConnected || !this._navigatorOnline) {
        return { queued: true, offline: true, actionId: key, idempotencyKey: key };
      }

      await this.flushPendingActions(targetRoom);
      return { queued: true, offline: false, actionId: key, idempotencyKey: key };
    }

    flushPendingActions(roomCodeOverride) {
      var targetRoom = Helpers.sanitizeRoomCode(roomCodeOverride || this._activeRoomCode);
      if (!targetRoom || !this._db || !this._socketConnected || !this._navigatorOnline) {
        return Promise.resolve({ skipped: true, remaining: this._actionQueue.pendingCount() });
      }
      var self = this;
      this._evaluateConnectionHealth();
      return this._actionQueue
        .flush(function (actionId, record) {
          var t0 = Date.now();
          var payload = Helpers.stripUndefined(
            Object.assign({}, record, {
              actionId: actionId,
              idempotencyKey: record.idempotencyKey || actionId,
              timestamp: self._ServerValue.TIMESTAMP
            })
          );
          return self._db
            .ref('rooms/' + targetRoom + '/actions/' + actionId)
            .set(payload)
            .then(function () {
              self._lastWriteRttMs = Date.now() - t0;
              if (self._actionQueue.pendingCount() === 0) self._firstPendingAtMs = 0;
              self._evaluateConnectionHealth();
            })
            .catch(function (err) {
              if (!self._socketConnected || !self._navigatorOnline) {
                if (err && typeof err === 'object') err.stopFlush = true;
              }
              throw err;
            });
        })
        .finally(function () {
          self._evaluateConnectionHealth();
        });
    }

    async attemptHostFailover(roomCode, mySid, graceMs) {
      if (!this._db || !roomCode || !mySid) return { promoted: false };
      var now = this.getEstimatedServerNowMs();
      var metaSnap = await this._db.ref('rooms/' + roomCode + '/meta').once('value');
      var meta = metaSnap.val();
      if (!meta || !meta.roomCode) return { promoted: false };
      if (meta.hostSessionId === mySid) return { promoted: false, alreadyHost: true };

      var playersSnap = await this._db.ref('rooms/' + roomCode + '/players').once('value');
      var playersMap = playersSnap.val() || {};

      if (!Helpers.shouldTriggerHostFailover(playersMap, meta.hostSessionId, now, graceMs || 9000)) {
        return { promoted: false };
      }

      var chosenSid = Helpers.pickNextHostSessionId(playersMap, meta.hostSessionId, now, 35000);
      if (chosenSid !== mySid) {
        return { promoted: false, electedSid: chosenSid };
      }

      var oldHostId = meta.hostSessionId;
      var tx = await this._db.ref('rooms/' + roomCode + '/meta/hostSessionId').transaction(function (cur) {
        if (cur !== oldHostId) return undefined;
        return mySid;
      });

      if (!tx || !tx.committed) {
        return { promoted: false };
      }

      var playerUpdates = {};
      if (oldHostId && playersMap[oldHostId]) {
        playerUpdates['players/' + oldHostId + '/isHost'] = false;
      }
      playerUpdates['players/' + mySid + '/isHost'] = true;
      playerUpdates['meta/updatedAt'] = this._ServerValue.TIMESTAMP;
      await this._db.ref('rooms/' + roomCode).update(playerUpdates);

      var snapshot = await this.readHostState(roomCode);
      var gt = meta.gameType || this._gameType;
      var sess = this.loadSession(gt);
      if (sess && sess.roomCode === roomCode) {
        sess.isHost = true;
        this.saveSession(sess, gt);
      }

      return {
        promoted: true,
        oldHostId: oldHostId,
        hostState: snapshot
      };
    }

    async leaveRoom(roomCode, mySid, opts) {
      opts = opts || {};
      var sid = mySid || this._mySid;
      var code = roomCode || this._activeRoomCode;
      this._clearRoomLivenessTimers();
      if (this._roomPresenceEvaluators) this._roomPresenceEvaluators.clear();
      this._heartbeatInFlight = false;
      await this._clearPresenceHandles(true);
      this._clearPersistedQueue(code);
      this._activeRoomCode = null;
      this._activePlayerSid = null;
      this._actionQueue.clear();
      this._evaluateConnectionHealth();

      if (!code || !sid || !this._db) return;
      try {
        var metaSnap = await this._db.ref('rooms/' + code + '/meta').once('value');
        var meta = metaSnap.val();
        if (meta && meta.phase === 'lobby' && opts.removeIfLobby !== false) {
          await this._db.ref('rooms/' + code + '/players/' + sid).remove();
          this.clearSession(opts.gameType || this._gameType);
        } else {
          // Mid-game leave keeps the seat and the saved session, so
          // reopening the game (or refreshing) returns to the same seat.
          var sess = this.loadSession(opts.gameType || this._gameType);
          if (sess && sess.roomCode === code) this.saveSession(sess, opts.gameType || this._gameType);
          await this._db.ref('rooms/' + code + '/players/' + sid).update({
            isConnected: false,
            lastSeen: this._ServerValue.TIMESTAMP
          });
        }
      } catch (e) {}
    }

    destroy() {
      this._clearRoomLivenessTimers();
      if (this._roomPresenceEvaluators) this._roomPresenceEvaluators.clear();
      this._heartbeatInFlight = false;
      this._clearPresenceHandles(true);
      if (this._weakCheckTimer) {
        clearInterval(this._weakCheckTimer);
        this._weakCheckTimer = null;
      }
      for (var i = 0; i < this._infoRefs.length; i++) {
        try {
          this._infoRefs[i].ref.off(this._infoRefs[i].evt, this._infoRefs[i].fn);
        } catch (e) {}
      }
      this._infoRefs = [];
      for (var j = 0; j < this._domListeners.length; j++) {
        try {
          var d = this._domListeners[j];
          d.target.removeEventListener(d.evt, d.fn);
        } catch (e) {}
      }
      this._domListeners = [];
      this._actionQueue.clear();
    }
  }

  FirebaseRealtimeEngine.CONNECTION_LABELS = cloneVal(CONNECTION_LABELS);
  return FirebaseRealtimeEngine;
});
