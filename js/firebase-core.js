/**
 * Core Firebase Realtime Database Repository, Clock-Sync, Presence & Recovery Layer.
 *
 * Canonical RTDB Schema under `/rooms/{roomCode}`:
 *   /meta:         { roomCode, gameType, phase, round, hostSessionId, createdAt, updatedAt, settings }
 *   /timer:        { phaseId, startedAt, durationMs, endsAt, pausedRemainingMs, status }
 *   /players/{id}: { name, avatar, color, isHost, isConnected, lastSeen, score, status, turnOrder, joinedAt }
 *   /publicState:  { ...game-specific shared state... }
 *   /privateState/{id}: { ...player-specific secrets (role, word, hand, bullet, etc.)... }
 *   /actions/{aid}:     { actionId, type, playerSessionId, round, phase, payload, timestamp }
 *   /hostState:    { version, updatedAt, snapshot }
 */
(function (global) {
  'use strict';

  var Helpers = global.GamiezHelpers;
  if (!Helpers) {
    throw new Error('GamiezFirebase requires js/firebase-helpers.js to be loaded first.');
  }

  var safeStorage = {
    get: function (storage, key) {
      try {
        return storage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    set: function (storage, key, val) {
      try {
        storage.setItem(key, val);
      } catch (e) {}
    },
    remove: function (storage, key) {
      try {
        storage.removeItem(key);
      } catch (e) {}
    }
  };

  var _initialized = false;
  var _initPromise = null;
  var _gameType = 'platform';
  var _config = null;
  var _db = null;
  var _ServerValue = { TIMESTAMP: { '.sv': 'timestamp' } };
  var _isMock = false;
  var _mySid = null;
  var _serverTimeOffsetMs = 0;
  var _socketConnected = false;
  var _navigatorOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  var _connectionState = 'reconnecting'; // 'connected' | 'reconnecting' | 'weak'
  var _connectionDetail = '';
  var _activeRoomCode = null;
  var _activePlayerSid = null;
  var _presenceHandles = [];
  var _heartbeatTimer = null;
  var _weakCheckTimer = null;
  var _offlineSinceMs = 0;
  var _lastWriteRttMs = 0;
  var _firstPendingAtMs = 0;
  var _wasDisconnected = false;
  var _okBannerTimer = null;
  var _reconnectCallbacks = [];
  var _connectionListeners = [];
  var _wakeLock = null;
  var _wakeTimer = null;
  var _actionQueue = new Helpers.ActionQueue();

  var _uiState = {
    mounted: false,
    roomCode: '',
    gameTitle: '',
    gameIcon: '',
    isMuted: false,
    onLeave: null,
    onToggleMute: null,
    onShowRules: null
  };

  function resolveSessionId(gameType) {
    if (global.__GAMIEZ_TEST_SID__) {
      return String(global.__GAMIEZ_TEST_SID__);
    }
    var key = 'gamiez_sid_' + gameType;
    var existing =
      (typeof sessionStorage !== 'undefined' && safeStorage.get(sessionStorage, key)) ||
      (typeof localStorage !== 'undefined' && safeStorage.get(localStorage, key));
    var sid = existing || 'g_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
    if (typeof sessionStorage !== 'undefined') safeStorage.set(sessionStorage, key, sid);
    if (typeof localStorage !== 'undefined') safeStorage.set(localStorage, key, sid);
    return sid;
  }

  function persistResolvedSid(gameType, sid) {
    var key = 'gamiez_sid_' + gameType;
    if (typeof sessionStorage !== 'undefined') safeStorage.set(sessionStorage, key, sid);
    if (typeof localStorage !== 'undefined') safeStorage.set(localStorage, key, sid);
    _mySid = sid;
  }

  function saveActiveSession(gameType, data) {
    var key = 'gamiez_sess_' + (gameType || _gameType);
    var payload = JSON.stringify(
      Object.assign({}, data, { gameType: gameType || _gameType, ts: Date.now() })
    );
    if (typeof sessionStorage !== 'undefined') safeStorage.set(sessionStorage, key, payload);
    if (typeof localStorage !== 'undefined') safeStorage.set(localStorage, key, payload);
  }

  function loadActiveSession(gameType) {
    var key = 'gamiez_sess_' + (gameType || _gameType);
    var raw =
      (typeof sessionStorage !== 'undefined' && safeStorage.get(sessionStorage, key)) ||
      (typeof localStorage !== 'undefined' && safeStorage.get(localStorage, key));
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.roomCode) return null;
      if (Date.now() - Number(parsed.ts || 0) > 43200000) {
        clearActiveSession(gameType);
        return null;
      }
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function clearActiveSession(gameType) {
    var key = 'gamiez_sess_' + (gameType || _gameType);
    if (typeof sessionStorage !== 'undefined') safeStorage.remove(sessionStorage, key);
    if (typeof localStorage !== 'undefined') safeStorage.remove(localStorage, key);
  }

  function evaluateConnectionState() {
    var now = Date.now();
    var nextState = 'connected';
    var nextDetail = '';

    if (!_navigatorOnline) {
      _offlineSinceMs = _offlineSinceMs || now;
      nextState = 'reconnecting';
      nextDetail = '📵 انقطع الإنترنت — خطواتك محفوظة وستُرسل تلقائياً فور عودة الشبكة';
    } else if (!_socketConnected) {
      _offlineSinceMs = _offlineSinceMs || now;
      nextState = 'reconnecting';
      nextDetail = _activeRoomCode
        ? '📡 إعادة الاتصال بغرفة ' + _activeRoomCode + '…'
        : '📡 جاري الاتصال بقاعدة البيانات…';
    } else {
      _offlineSinceMs = 0;
      var pendingCount = _actionQueue.pendingCount();
      var queuedTooLong = pendingCount > 0 && _firstPendingAtMs && now - _firstPendingAtMs > 2000;
      if (queuedTooLong || _lastWriteRttMs > 2500) {
        nextState = 'weak';
        nextDetail = pendingCount > 0
          ? '📶 اتصال ضعيف — جاري إرسال (' + pendingCount + ') إجراء محفوظ…'
          : '📶 اتصال ضعيف — استجابة الشبكة بطيئة';
      } else {
        nextState = 'connected';
        nextDetail = '';
      }
    }

    var changed = nextState !== _connectionState || nextDetail !== _connectionDetail;
    _connectionState = nextState;
    _connectionDetail = nextDetail;

    if (changed) {
      updateConnectionUI(nextState, nextDetail);
      for (var i = 0; i < _connectionListeners.length; i++) {
        try {
          _connectionListeners[i]({
            state: nextState,
            detail: nextDetail,
            socketConnected: _socketConnected,
            online: _navigatorOnline,
            pendingCount: _actionQueue.pendingCount()
          });
        } catch (e) {}
      }
    }
  }

  function configurePresence(roomCode, sid) {
    clearPresenceHandles();
    if (!_db || !roomCode || !sid) return;
    _activeRoomCode = roomCode;
    _activePlayerSid = sid;

    var playerRef = _db.ref('rooms/' + roomCode + '/players/' + sid);
    var isConnRef = playerRef.child('isConnected');
    var lastSeenRef = playerRef.child('lastSeen');

    try {
      isConnRef.onDisconnect().set(false);
      lastSeenRef.onDisconnect().set(_ServerValue.TIMESTAMP);
      _presenceHandles.push(isConnRef, lastSeenRef);
    } catch (e) {}

    if (_socketConnected && _navigatorOnline) {
      var t0 = Date.now();
      playerRef
        .update({
          isConnected: true,
          lastSeen: _ServerValue.TIMESTAMP
        })
        .then(function () {
          _lastWriteRttMs = Date.now() - t0;
          evaluateConnectionState();
        })
        .catch(function () {});
    }

    if (_heartbeatTimer) clearInterval(_heartbeatTimer);
    _heartbeatTimer = setInterval(function () {
      if (!_activeRoomCode || !_activePlayerSid || !_socketConnected || !_navigatorOnline) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      var tStart = Date.now();
      _db
        .ref('rooms/' + _activeRoomCode + '/players/' + _activePlayerSid)
        .update({
          isConnected: true,
          lastSeen: _ServerValue.TIMESTAMP
        })
        .then(function () {
          _lastWriteRttMs = Date.now() - tStart;
          evaluateConnectionState();
        })
        .catch(function () {});
    }, 15000);

    requestWakeLock();
  }

  function clearPresenceHandles(cancelDisconnect) {
    if (_heartbeatTimer) {
      clearInterval(_heartbeatTimer);
      _heartbeatTimer = null;
    }
    if (cancelDisconnect && _presenceHandles.length) {
      for (var i = 0; i < _presenceHandles.length; i++) {
        try {
          _presenceHandles[i].onDisconnect().cancel();
        } catch (e) {}
      }
    }
    _presenceHandles = [];
  }

  function requestWakeLock() {
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.wakeLock &&
        typeof document !== 'undefined' &&
        !document.hidden &&
        _activeRoomCode &&
        (!_wakeLock || _wakeLock.released)
      ) {
        navigator.wakeLock
          .request('screen')
          .then(function (lock) {
            _wakeLock = lock;
          })
          .catch(function () {});
      }
    } catch (e) {}
  }

  function flushPendingActions() {
    if (!_activeRoomCode || !_db || !_socketConnected || !_navigatorOnline) {
      return Promise.resolve({ skipped: true });
    }
    var targetRoom = _activeRoomCode;
    return _actionQueue.flush(function (actionId, record) {
      var t0 = Date.now();
      var payload = Helpers.stripUndefined(
        Object.assign({}, record, {
          actionId: actionId,
          timestamp: _ServerValue.TIMESTAMP
        })
      );
      return _db
        .ref('rooms/' + targetRoom + '/actions/' + actionId)
        .set(payload)
        .then(function () {
          _lastWriteRttMs = Date.now() - t0;
          if (_actionQueue.pendingCount() === 0) _firstPendingAtMs = 0;
          evaluateConnectionState();
        })
        .catch(function (err) {
          if (!_socketConnected || !_navigatorOnline) {
            if (err && typeof err === 'object') err.stopFlush = true;
          }
          throw err;
        });
    });
  }

  function triggerReconnectRecovery() {
    try {
      if (_db && typeof _db.goOnline === 'function') {
        _db.goOnline();
      }
    } catch (e) {}
    if (_activeRoomCode && _activePlayerSid) {
      configurePresence(_activeRoomCode, _activePlayerSid);
      flushPendingActions();
    }
    requestWakeLock();
    for (var i = 0; i < _reconnectCallbacks.length; i++) {
      try {
        _reconnectCallbacks[i]();
      } catch (e) {}
    }
    evaluateConnectionState();
  }

  function init(gameType) {
    if (_initPromise) return _initPromise;
    _gameType = gameType || 'platform';
    _config = Object.assign(
      { databaseURL: 'https://village-gamez-default-rtdb.firebaseio.com' },
      global.GAMIEZ_FIREBASE_CONFIG || {},
      global.__GAMIEZ_FIREBASE_OVERRIDE__ || {}
    );
    _mySid = resolveSessionId(_gameType);

    _initPromise = (async function () {
      if (typeof global.__FIREBASE_TEST_ADAPTER__ === 'function') {
        var adapter = await global.__FIREBASE_TEST_ADAPTER__(_config, _gameType, _mySid);
        _db = adapter.db;
        _ServerValue = adapter.ServerValue || { TIMESTAMP: { '.sv': 'timestamp' } };
        _isMock = true;
        if (adapter.sid) persistResolvedSid(_gameType, adapter.sid);
      } else {
        if (typeof global.firebase === 'undefined') {
          throw new Error('Firebase SDK failed to load.');
        }
        if (!global.firebase.apps || !global.firebase.apps.length) {
          global.firebase.initializeApp(_config);
        }
        _db = global.firebase.database();
        _ServerValue = global.firebase.database.ServerValue;

        if (_config.apiKey && _config.projectId && typeof global.firebase.auth === 'function') {
          try {
            var auth = global.firebase.auth();
            var user = auth.currentUser;
            if (!user) {
              var cred = await auth.signInAnonymously();
              user = cred && cred.user;
            }
            if (user && user.uid) {
              persistResolvedSid(_gameType, user.uid);
            }
          } catch (authErr) {
            console.warn('[GamiezFirebase] Anonymous auth unavailable, falling back to session ID:', authErr);
          }
        }
      }

      // 1. Subscribe to server clock offset (.info/serverTimeOffset)
      _db.ref('.info/serverTimeOffset').on('value', function (snap) {
        _serverTimeOffsetMs = Number(snap && typeof snap.val === 'function' ? snap.val() : 0) || 0;
      });

      // 2. Subscribe to RTDB socket connection state (.info/connected)
      _db.ref('.info/connected').on('value', function (snap) {
        var isConnected = Boolean(snap && typeof snap.val === 'function' ? snap.val() : false);
        var cameBack = !_socketConnected && isConnected;
        _socketConnected = isConnected;
        if (cameBack) {
          if (_activeRoomCode && _activePlayerSid) {
            configurePresence(_activeRoomCode, _activePlayerSid);
            flushPendingActions();
          }
          for (var i = 0; i < _reconnectCallbacks.length; i++) {
            try {
              _reconnectCallbacks[i]();
            } catch (e) {}
          }
        }
        evaluateConnectionState();
      });

      // 3. Browser network & visibility recovery listeners
      if (typeof global.addEventListener === 'function') {
        global.addEventListener('online', function () {
          _navigatorOnline = true;
          triggerReconnectRecovery();
        });
        global.addEventListener('offline', function () {
          _navigatorOnline = false;
          evaluateConnectionState();
        });
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', function () {
          if (!document.hidden) {
            _navigatorOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
            triggerReconnectRecovery();
          }
        });
      }

      if (!_weakCheckTimer) {
        _weakCheckTimer = setInterval(function () {
          evaluateConnectionState();
        }, 1000);
      }

      _actionQueue.onChange(function (count) {
        if (count > 0 && !_firstPendingAtMs) _firstPendingAtMs = Date.now();
        if (count === 0) _firstPendingAtMs = 0;
        evaluateConnectionState();
      });

      evaluateConnectionState();
      _initialized = true;
      return {
        sid: _mySid,
        db: _db,
        isMock: _isMock,
        ServerValue: _ServerValue
      };
    })();

    return _initPromise;
  }

  function serverNow() {
    return Helpers.computeServerNowMs(Date.now(), _serverTimeOffsetMs);
  }

  function remainingMs(timerObj) {
    return Helpers.computeRemainingMs(timerObj, serverNow());
  }

  function serverTimestamp() {
    return _ServerValue.TIMESTAMP;
  }

  /* ──────────────── Room Repository ──────────────── */
  var RoomRepo = {
    createRoom: async function (opts) {
      await init(opts.gameType || _gameType);
      var sid = _mySid;
      var gameType = opts.gameType || _gameType;
      var attempts = 0;
      var finalCode = null;
      var requested = opts.roomCode ? Helpers.sanitizeRoomCode(opts.roomCode) : '';

      while (attempts < 6) {
        attempts++;
        var candidate = attempts === 1 && requested ? requested : Helpers.generateRoomCode(4);
        var metaPayload = Helpers.stripUndefined({
          roomCode: candidate,
          gameType: gameType,
          phase: opts.initialPhase || 'lobby',
          round: Number(opts.initialRound || 0),
          hostSessionId: sid,
          createdAt: _ServerValue.TIMESTAMP,
          updatedAt: _ServerValue.TIMESTAMP,
          settings: opts.settings || {}
        });

        var tx = await _db.ref('rooms/' + candidate + '/meta').transaction(function (cur) {
          if (cur && cur.roomCode) return undefined; // Collision abort
          return metaPayload;
        });

        if (tx && tx.committed) {
          finalCode = candidate;
          break;
        }
        if (requested && attempts === 1) {
          // If caller insisted on a specific code and lost, continue with auto codes unless strict
          if (opts.strictCode) {
            throw new Error('كود الغرفة مستخدم بالفعل، جرّب كوداً آخر');
          }
        }
      }

      if (!finalCode) {
        throw new Error('تعذّر إنشاء كود غرفة فريد، حاول مرة أخرى');
      }

      var now = serverNow();
      var playerRecord = Helpers.stripUndefined(
        Object.assign(
          {
            name: String(opts.hostName || 'المضيف').trim().slice(0, 24) || 'المضيف',
            avatar: opts.avatar || '',
            color: opts.color || '',
            isHost: true,
            isConnected: true,
            lastSeen: _ServerValue.TIMESTAMP,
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
            startedAt: _ServerValue.TIMESTAMP
          })
      );

      var bundle = {};
      bundle['timer'] = timerPayload;
      bundle['players/' + sid] = playerRecord;
      bundle['publicState'] = Helpers.stripUndefined(opts.initialPublicState || { ready: true });
      if (opts.initialHostState !== undefined) {
        bundle['hostState'] = {
          version: 1,
          updatedAt: _ServerValue.TIMESTAMP,
          snapshot: JSON.stringify(opts.initialHostState)
        };
      }

      await _db.ref('rooms/' + finalCode).update(bundle);
      configurePresence(finalCode, sid);
      saveActiveSession(gameType, {
        roomCode: finalCode,
        isHost: true,
        playerName: playerRecord.name
      });
      setRoomCodeUI(finalCode);
      return { roomCode: finalCode, playerSessionId: sid };
    },

    joinRoom: async function (opts) {
      await init(opts.gameType || _gameType);
      var sid = _mySid;
      var gameType = opts.gameType || _gameType;
      var code = Helpers.sanitizeRoomCode(opts.roomCode);
      if (code.length < 4) throw new Error('أدخل كود غرفة صحيح');

      var metaSnap = await _db.ref('rooms/' + code + '/meta').once('value');
      var meta = metaSnap.val();
      if (!meta || !meta.roomCode) {
        throw new Error('الغرفة غير موجودة أو انتهت');
      }
      if (meta.gameType && meta.gameType !== gameType) {
        throw new Error('هذا الكود خاص بلعبة أخرى (' + meta.gameType + ')');
      }

      var existingSnap = await _db.ref('rooms/' + code + '/players/' + sid).once('value');
      var existing = existingSnap.val();

      if (existing) {
        var patch = {
          isConnected: true,
          lastSeen: _ServerValue.TIMESTAMP
        };
        if (opts.playerName && String(opts.playerName).trim()) {
          patch.name = String(opts.playerName).trim().slice(0, 24);
        }
        await _db.ref('rooms/' + code + '/players/' + sid).update(patch);
      } else {
        if (opts.reconnectOnly) {
          throw new Error('انتهت جلستك السابقة في هذه الغرفة');
        }
        var playersSnap = await _db.ref('rooms/' + code + '/players').once('value');
        var allPlayers = playersSnap.val() || {};
        var maxOrder = -1;
        Object.keys(allPlayers).forEach(function (k) {
          var o = Number(allPlayers[k] && allPlayers[k].turnOrder);
          if (Number.isFinite(o) && o > maxOrder) maxOrder = o;
        });

        var now = serverNow();
        var cleanName = String(opts.playerName || 'لاعب').trim().slice(0, 24) || 'لاعب';
        var newPlayer = Helpers.stripUndefined(
          Object.assign(
            {
              name: cleanName,
              avatar: opts.avatar || '',
              color: opts.color || '',
              isHost: meta.hostSessionId === sid,
              isConnected: true,
              lastSeen: _ServerValue.TIMESTAMP,
              score: 0,
              status: meta.phase === 'lobby' ? 'ready' : 'spectator',
              turnOrder: maxOrder + 1,
              joinedAt: now
            },
            opts.extraPlayerFields || {}
          )
        );
        await _db.ref('rooms/' + code + '/players/' + sid).set(newPlayer);
      }

      configurePresence(code, sid);
      saveActiveSession(gameType, {
        roomCode: code,
        isHost: meta.hostSessionId === sid,
        playerName: String(opts.playerName || (existing && existing.name) || 'لاعب').trim()
      });
      setRoomCodeUI(code);
      return {
        roomCode: code,
        playerSessionId: sid,
        meta: meta,
        isHost: meta.hostSessionId === sid,
        isRejoin: Boolean(existing)
      };
    },

    subscribeRoom: function (roomCode, sid, handlers) {
      handlers = handlers || {};
      var base = 'rooms/' + roomCode;
      var listeners = [];

      function attach(subPath, cb) {
        if (typeof cb !== 'function') return;
        var r = _db.ref(base + '/' + subPath);
        var wrapped = function (snap) {
          cb(snap ? snap.val() : null, snap);
        };
        r.on('value', wrapped);
        listeners.push({ ref: r, event: 'value', fn: wrapped });
      }

      attach('meta', handlers.onMeta);
      attach('timer', handlers.onTimer);
      attach('players', handlers.onPlayers);
      attach('publicState', handlers.onPublicState);
      attach('privateState/' + sid, handlers.onPrivateState);

      return {
        unsubscribe: function () {
          for (var i = 0; i < listeners.length; i++) {
            try {
              listeners[i].ref.off(listeners[i].event, listeners[i].fn);
            } catch (e) {}
          }
          listeners = [];
        }
      };
    },

    subscribeHostActions: function (roomCode, onAction) {
      var ref = _db.ref('rooms/' + roomCode + '/actions');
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
          console.error('[GamiezFirebase] host action error:', err);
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
    },

    readHostState: async function (roomCode) {
      var snap = await _db.ref('rooms/' + roomCode + '/hostState').once('value');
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
    },

    commitHostBundle: async function (roomCode, bundle) {
      if (!_db || !roomCode || !bundle) return;
      var t0 = Date.now();
      var updates = {};

      if (bundle.metaPatch && typeof bundle.metaPatch === 'object') {
        Object.keys(bundle.metaPatch).forEach(function (k) {
          if (bundle.metaPatch[k] !== undefined) {
            updates['meta/' + k] = Helpers.stripUndefined(bundle.metaPatch[k]);
          }
        });
        updates['meta/updatedAt'] = _ServerValue.TIMESTAMP;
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
        updates['publicState'] = Helpers.stripUndefined(bundle.publicState);
      }

      if (bundle.privateStates && typeof bundle.privateStates === 'object') {
        Object.keys(bundle.privateStates).forEach(function (pid) {
          updates['privateState/' + pid] =
            bundle.privateStates[pid] === null
              ? null
              : Helpers.stripUndefined(bundle.privateStates[pid]);
        });
      }

      if (bundle.hostState !== undefined) {
        updates['hostState'] = {
          version: Number(bundle.hostStateVersion || Date.now()),
          updatedAt: _ServerValue.TIMESTAMP,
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
      await _db.ref('rooms/' + roomCode).update(updates);
      _lastWriteRttMs = Date.now() - t0;
      evaluateConnectionState();
    },

    submitAction: async function (roomCode, opts) {
      opts = opts || {};
      var actionId =
        opts.actionId ||
        Helpers.buildActionId({
          round: opts.round,
          phase: opts.phase,
          step: opts.step,
          type: opts.type,
          playerSessionId: opts.playerSessionId || _mySid,
          dedupeScope: opts.dedupeScope || 'phase',
          nonce: opts.nonce
        });

      var record = {
        actionId: actionId,
        type: String(opts.type || 'act'),
        playerSessionId: String(opts.playerSessionId || _mySid),
        round: Math.max(0, parseInt(opts.round, 10) || 0),
        phase: String(opts.phase || 'lobby'),
        payload: Helpers.stripUndefined(opts.payload || {}),
        clientCreatedAt: Date.now()
      };

      var enq = _actionQueue.enqueue(actionId, record, {
        replaceOnChange: Boolean(opts.replaceOnChange)
      });
      if (enq.duplicate) {
        return { queued: false, deduplicated: true, actionId: actionId };
      }

      if (!_socketConnected || !_navigatorOnline) {
        return { queued: true, offline: true, actionId: actionId };
      }

      await flushPendingActions();
      return { queued: true, offline: false, actionId: actionId };
    },

    attemptHostFailover: async function (roomCode, mySid, graceMs) {
      if (!_db || !roomCode || !mySid) return { promoted: false };
      var now = serverNow();
      var metaSnap = await _db.ref('rooms/' + roomCode + '/meta').once('value');
      var meta = metaSnap.val();
      if (!meta || !meta.roomCode) return { promoted: false };
      if (meta.hostSessionId === mySid) return { promoted: false, alreadyHost: true };

      var playersSnap = await _db.ref('rooms/' + roomCode + '/players').once('value');
      var playersMap = playersSnap.val() || {};

      if (!Helpers.shouldTriggerHostFailover(playersMap, meta.hostSessionId, now, graceMs || 9000)) {
        return { promoted: false };
      }

      var chosenSid = Helpers.pickNextHostSessionId(playersMap, meta.hostSessionId, now, 35000);
      if (chosenSid !== mySid) {
        return { promoted: false, electedSid: chosenSid };
      }

      var oldHostId = meta.hostSessionId;
      var tx = await _db.ref('rooms/' + roomCode + '/meta/hostSessionId').transaction(function (cur) {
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
      playerUpdates['meta/updatedAt'] = _ServerValue.TIMESTAMP;
      await _db.ref('rooms/' + roomCode).update(playerUpdates);

      var snapshot = await RoomRepo.readHostState(roomCode);
      var sess = loadActiveSession(meta.gameType || _gameType);
      if (sess && sess.roomCode === roomCode) {
        sess.isHost = true;
        saveActiveSession(meta.gameType || _gameType, sess);
      }

      return {
        promoted: true,
        oldHostId: oldHostId,
        hostState: snapshot
      };
    },

    leaveRoom: async function (roomCode, mySid, opts) {
      opts = opts || {};
      var sid = mySid || _mySid;
      var code = roomCode || _activeRoomCode;
      clearPresenceHandles(true);
      clearActiveSession(opts.gameType || _gameType);
      _activeRoomCode = null;
      _activePlayerSid = null;
      _actionQueue.clear();
      setRoomCodeUI('');
      evaluateConnectionState();

      if (!code || !sid || !_db) return;
      try {
        var metaSnap = await _db.ref('rooms/' + code + '/meta').once('value');
        var meta = metaSnap.val();
        if (meta && meta.phase === 'lobby' && opts.removeIfLobby !== false) {
          await _db.ref('rooms/' + code + '/players/' + sid).remove();
        } else {
          await _db.ref('rooms/' + code + '/players/' + sid).update({
            isConnected: false,
            lastSeen: _ServerValue.TIMESTAMP
          });
        }
      } catch (e) {}
    },

    readMeta: async function (roomCode) {
      await init(_gameType);
      var code = Helpers.sanitizeRoomCode(roomCode);
      if (!code) return null;
      var snap = await _db.ref('rooms/' + code + '/meta').once('value');
      return snap.val();
    },

    rawDb: function () {
      return _db;
    }
  };

  /* ──────────────── Shared Shell UI ──────────────── */
  function ensureShellElements(opts) {
    if (typeof document === 'undefined' || !document.body) return null;
    opts = opts || {};
    var header = document.getElementById('gz-topbar');
    if (!header) {
      header = document.createElement('header');
      header.id = 'gz-topbar';
      header.className = 'gz-topbar';
      header.setAttribute('dir', 'rtl');
      document.body.prepend(header);
    }

    var banner = document.getElementById('gz-net-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'gz-net-banner';
      banner.className = 'gz-net-banner';
      banner.setAttribute('role', 'status');
      banner.setAttribute('aria-live', 'polite');
      banner.hidden = true;
      header.insertAdjacentElement('afterend', banner);
    }

    var toastHost = document.getElementById('gz-toast-host');
    if (!toastHost) {
      toastHost = document.createElement('div');
      toastHost.id = 'gz-toast-host';
      toastHost.className = 'gz-toast-host';
      toastHost.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastHost);
    }

    var iconHtml = opts.gameIcon ? '<span class="gz-brand-ico" aria-hidden="true">' + Helpers.esc(opts.gameIcon) + '</span>' : '';
    var titleHtml = '<span class="gz-brand-title">' + Helpers.esc(opts.gameTitle || 'ألعابنا') + '</span>';

    var actionsHtml = '';
    if (typeof opts.onToggleMute === 'function') {
      actionsHtml +=
        '<button type="button" id="gz-mute-btn" class="gz-top-btn" aria-label="كتم أو تشغيل الصوت">' +
        (opts.isMuted ? '🔇' : '🔊') +
        '</button>';
    }
    if (typeof opts.onShowRules === 'function') {
      actionsHtml +=
        '<button type="button" id="gz-rules-btn" class="gz-top-btn" aria-label="قواعد اللعبة">❓</button>';
    }
    if (Array.isArray(opts.extraButtons)) {
      for (var i = 0; i < opts.extraButtons.length; i++) {
        var eb = opts.extraButtons[i];
        actionsHtml +=
          '<button type="button" id="' +
          Helpers.esc(eb.id || 'gz-extra-' + i) +
          '" class="gz-top-btn">' +
          Helpers.esc(eb.label) +
          '</button>';
      }
    }
    actionsHtml +=
      '<button type="button" id="gz-leave-btn" class="gz-top-btn gz-leave-btn" hidden>خروج</button>';

    header.innerHTML =
      '<div class="gz-top-start">' +
      '<a href="index.html" id="gz-home-link" class="gz-home-link" title="العودة لكل الألعاب">🏠 <span class="gz-home-txt">الألعاب</span></a>' +
      '<div class="gz-brand">' +
      iconHtml +
      titleHtml +
      '</div>' +
      '</div>' +
      '<div class="gz-top-end">' +
      '<button type="button" id="gz-room-pill" class="gz-room-pill" hidden aria-label="نسخ كود الغرفة ورابط الدعوة" title="اضغط لنسخ رابط الدعوة">' +
      '<span class="gz-room-lbl">الكود</span>' +
      '<b id="gz-room-code-val" dir="ltr"></b>' +
      '<span class="gz-room-copy" id="gz-room-copy-ico">📋</span>' +
      '</button>' +
      '<span id="gz-conn-pill" class="gz-conn-pill is-connected" aria-live="polite">' +
      '<span class="gz-conn-dot" aria-hidden="true"></span>' +
      '<span id="gz-conn-txt">متصل</span>' +
      '</span>' +
      '<div class="gz-top-actions">' +
      actionsHtml +
      '</div>' +
      '</div>';

    var homeLink = document.getElementById('gz-home-link');
    if (homeLink) {
      homeLink.addEventListener('click', function () {
        clearActiveSession(_gameType);
      });
    }

    var pill = document.getElementById('gz-room-pill');
    if (pill) {
      pill.addEventListener('click', function () {
        if (!_uiState.roomCode) return;
        var baseUrl = location.href.split('#')[0];
        var invite = location.protocol.startsWith('http') ? baseUrl + '#' + _uiState.roomCode : _uiState.roomCode;
        var ico = document.getElementById('gz-room-copy-ico');
        var done = function () {
          if (ico) ico.textContent = '✅';
          showToast('تم نسخ رابط الغرفة (' + _uiState.roomCode + ')', 'ok');
          setTimeout(function () {
            if (ico) ico.textContent = '📋';
          }, 1800);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(invite).then(done, function () {
            done();
          });
        } else {
          done();
        }
      });
    }

    var muteBtn = document.getElementById('gz-mute-btn');
    if (muteBtn && typeof opts.onToggleMute === 'function') {
      muteBtn.addEventListener('click', function () {
        opts.onToggleMute(muteBtn);
      });
    }
    var rulesBtn = document.getElementById('gz-rules-btn');
    if (rulesBtn && typeof opts.onShowRules === 'function') {
      rulesBtn.addEventListener('click', function () {
        opts.onShowRules();
      });
    }
    var leaveBtn = document.getElementById('gz-leave-btn');
    if (leaveBtn) {
      leaveBtn.addEventListener('click', function () {
        if (typeof _uiState.onLeave === 'function') {
          _uiState.onLeave();
        }
      });
    }
    if (Array.isArray(opts.extraButtons)) {
      for (var j = 0; j < opts.extraButtons.length; j++) {
        (function (btnCfg, idx) {
          var bEl = document.getElementById(btnCfg.id || 'gz-extra-' + idx);
          if (bEl && typeof btnCfg.onClick === 'function') {
            bEl.addEventListener('click', btnCfg.onClick);
          }
        })(opts.extraButtons[j], j);
      }
    }

    _uiState.mounted = true;
    updateConnectionUI(_connectionState, _connectionDetail);
    return header;
  }

  function setRoomCodeUI(code) {
    _uiState.roomCode = code || '';
    if (typeof document === 'undefined') return;
    var pill = document.getElementById('gz-room-pill');
    var valEl = document.getElementById('gz-room-code-val');
    var leaveBtn = document.getElementById('gz-leave-btn');
    if (pill && valEl) {
      if (_uiState.roomCode) {
        valEl.textContent = _uiState.roomCode;
        pill.hidden = false;
      } else {
        pill.hidden = true;
      }
    }
    if (leaveBtn) {
      leaveBtn.hidden = !(_uiState.roomCode && typeof _uiState.onLeave === 'function');
    }
  }

  function updateConnectionUI(state, detail) {
    if (typeof document === 'undefined') return;
    var pill = document.getElementById('gz-conn-pill');
    var txt = document.getElementById('gz-conn-txt');
    var banner = document.getElementById('gz-net-banner');

    var label = state === 'reconnecting' ? 'إعادة الاتصال...' : state === 'weak' ? 'اتصال ضعيف' : 'متصل';

    if (pill) {
      pill.className = 'gz-conn-pill is-' + state;
    }
    if (txt) {
      txt.textContent = label;
    }

    if (banner) {
      if (_okBannerTimer) {
        clearTimeout(_okBannerTimer);
        _okBannerTimer = null;
      }
      if (state === 'reconnecting' || state === 'weak') {
        _wasDisconnected = true;
        banner.className = 'gz-net-banner is-' + state;
        banner.textContent = detail || label;
        banner.hidden = false;
      } else if (_wasDisconnected) {
        _wasDisconnected = false;
        banner.className = 'gz-net-banner is-restored';
        banner.textContent = '✅ تمت استعادة الاتصال بنجاح';
        banner.hidden = false;
        _okBannerTimer = setTimeout(function () {
          if (_connectionState === 'connected') {
            banner.hidden = true;
          }
        }, 2200);
      } else {
        banner.hidden = true;
      }
    }
  }

  function showToast(msg, kind) {
    if (typeof document === 'undefined') return;
    var host = document.getElementById('gz-toast-host');
    if (!host) return;
    var el = document.createElement('div');
    el.className = 'gz-toast' + (kind ? ' is-' + kind : '');
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(function () {
      el.classList.add('is-leaving');
      setTimeout(function () {
        el.remove();
      }, 260);
    }, 2800);
  }

  function showRejoinToast(roomCode, onCancel) {
    if (typeof document === 'undefined') return null;
    var existing = document.getElementById('gz-rejoin-toast');
    if (existing) existing.remove();
    var bar = document.createElement('div');
    bar.id = 'gz-rejoin-toast';
    bar.className = 'gz-rejoin-toast';
    var span = document.createElement('span');
    span.textContent = '🔄 بنرجّعك لغرفة ' + roomCode + '…';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'إلغاء';
    btn.onclick = function () {
      bar.remove();
      if (typeof onCancel === 'function') onCancel();
    };
    bar.append(span, btn);
    document.body.appendChild(bar);
    return {
      close: function () {
        bar.remove();
      }
    };
  }

  var UI = {
    mountTopBar: function (opts) {
      _uiState.gameTitle = opts.gameTitle || '';
      _uiState.gameIcon = opts.gameIcon || '';
      _uiState.isMuted = Boolean(opts.isMuted);
      _uiState.onLeave = opts.onLeave || null;
      _uiState.onToggleMute = opts.onToggleMute || null;
      _uiState.onShowRules = opts.onShowRules || null;
      ensureShellElements(opts);
      if (opts.roomCode) setRoomCodeUI(opts.roomCode);
    },
    setRoomCode: setRoomCodeUI,
    setOnLeave: function (fn) {
      _uiState.onLeave = fn;
      setRoomCodeUI(_uiState.roomCode);
    },
    setMuted: function (muted) {
      _uiState.isMuted = Boolean(muted);
      var btn = typeof document !== 'undefined' && document.getElementById('gz-mute-btn');
      if (btn) btn.textContent = _uiState.isMuted ? '🔇' : '🔊';
    },
    setConnectionState: updateConnectionUI,
    toast: showToast,
    showRejoinToast: showRejoinToast
  };

  global.GamiezFirebase = {
    init: init,
    getSid: function () {
      return _mySid || resolveSessionId(_gameType);
    },
    serverNow: serverNow,
    remainingMs: remainingMs,
    serverTimestamp: serverTimestamp,
    getOffsetMs: function () {
      return _serverTimeOffsetMs;
    },
    isConnected: function () {
      return _socketConnected && _navigatorOnline;
    },
    getConnectionState: function () {
      return _connectionState;
    },
    onConnectionChange: function (fn) {
      if (typeof fn === 'function') _connectionListeners.push(fn);
    },
    onReconnect: function (fn) {
      if (typeof fn === 'function') _reconnectCallbacks.push(fn);
    },
    saveActiveSession: saveActiveSession,
    loadActiveSession: loadActiveSession,
    clearActiveSession: clearActiveSession,
    configurePresence: configurePresence,
    RoomRepo: RoomRepo,
    UI: UI,
    _queue: _actionQueue
  };
})(typeof window !== 'undefined' ? window : globalThis);
