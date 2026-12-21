/**
 * High-level Game Room Bridge decoupling multiplayer party games from raw RTDB calls.
 * Supports:
 *   - Host-authoritative state reducer (`handleAction`) + atomic multi-path RTDB commits
 *   - Split publicState vs per-player privateState/{sid}
 *   - Serialized hostState snapshots for atomic host failover (`runTransaction`)
 *   - Synchronized `/timer` + `.info/serverTimeOffset` server clock
 *   - Offline action buffering + idempotent deduplication + auto-rejoin
 */
(function (global) {
  'use strict';

  var FB = global.GamiezFirebase;
  var Helpers = global.GamiezHelpers;
  if (!FB || !Helpers) {
    throw new Error('GamiezRoomBridge requires js/firebase-helpers.js and js/firebase-core.js');
  }

  function create(adapter) {
    if (!adapter || !adapter.gameType) {
      throw new Error('GamiezRoomBridge.create requires { gameType } adapter config');
    }

    var state = {
      initialized: false,
      sid: null,
      roomCode: '',
      isHost: false,
      playerName: '',
      S: null, // Authoritative host state (only active when isHost === true)
      roomMeta: null,
      roomTimer: null,
      roomPlayers: {},
      rawRoomPlayers: {},
      publicState: null,
      privateState: null,
      actionStep: 0,
      pendingActionIds: [],
      roomSub: null,
      actionsSub: null,
      hostTickTimer: null,
      failoverTimer: null,
      emitScheduled: false,
      closing: false,
      rejoinUi: null
    };

    function ctxObj() {
      return {
        sid: state.sid,
        hostSid: state.isHost ? state.sid : (state.roomMeta && state.roomMeta.hostSessionId) || state.sid,
        roomCode: state.roomCode,
        isHost: state.isHost,
        roomPlayers: state.roomPlayers,
        roomMeta: state.roomMeta,
        roomTimer: state.roomTimer,
        serverNow: function () {
          return FB.getEstimatedServerNowMs();
        },
        remainingMs: function (timerOverride) {
          return FB.computeRemainingTimer(timerOverride || state.roomTimer).remainingMs;
        },
        computeRemainingTimer: function (timerOverride) {
          return FB.computeRemainingTimer(timerOverride || state.roomTimer);
        },
        setPhaseTimer: function (opts) {
          return FB.setPhaseTimer(state.roomCode, opts);
        },
        serverTimestamp: function () {
          return FB.serverTimestamp();
        },
        buildTimer: function (opts) {
          return Helpers.buildTimerState(
            Object.assign(
              {
                serverNowMs: FB.serverNow(),
                startedAt: FB.serverTimestamp()
              },
              opts || {}
            )
          );
        },
        isOnline: function (pid) {
          if (!pid) return false;
          if (pid === state.sid) return FB.isConnected();
          var raw = state.rawRoomPlayers && state.rawRoomPlayers[pid];
          if (raw) return FB.isPlayerOnline(raw, pid);
          var rp = state.roomPlayers && state.roomPlayers[pid];
          if (!rp) return false;
          return rp.isOnline !== undefined ? rp.isOnline === true : rp.isConnected === true;
        },
        sync: syncHost
      };
    }

    // ── Google-or-guest sign-in + stats (js/gamiez-auth.js) ──
    // Online create/join/rejoin require a signed-in user: Google
    // (stats + leaderboard) or anonymous guest (also stats + leaderboard, anon uid).
    // Identity binds to auth.uid either way. Single-device modes never
    // touch the bridge, so they stay open without any sign-in.
    async function requireAuth() {
      var A = global.GamiezAuth;
      if (!A || typeof A.requireSignIn !== 'function') {
        var err = new Error('تسجيل الدخول مطلوب للعب الأونلاين');
        err.code = 'auth/not-configured';
        throw err;
      }
      var user = await A.requireSignIn();
      await init();
      // Identity may have changed if the player just signed in via the gate.
      if (typeof FB.refreshAuthIdentity === 'function') {
        state.sid = FB.refreshAuthIdentity() || state.sid;
      } else if (user && user.uid) {
        state.sid = user.uid;
      }
      return user;
    }

    function preferredName(fallback) {
      var A = global.GamiezAuth;
      var n = A && typeof A.displayName === 'function' ? A.displayName() : '';
      return String(n || fallback || 'لاعب').trim().slice(0, 24) || 'لاعب';
    }

    // Games expose a uniform publicState.matchResult at match end:
    // { matchKey, participants:[sid], winners:[sid] } (null otherwise).
    // Each Google-signed-in participant records their own result exactly
    // once (guests included, keyed by anonymous uid).
    // (server-side marker transaction in GamiezAuth.recordResult).
    var _statsAttempted = {};
    function maybeRecordStats(publicState) {
      var A = global.GamiezAuth;
      if (!A || typeof A.recordResult !== 'function' || !A.isSignedIn()) return;
      var mr = publicState && publicState.matchResult;
      if (!mr || !mr.matchKey || !Array.isArray(mr.participants)) return;
      if (mr.participants.indexOf(state.sid) === -1) return;
      var guard = state.roomCode + '|' + mr.matchKey;
      if (_statsAttempted[guard]) return;
      _statsAttempted[guard] = true;
      A.recordResult({
        gameId: adapter.gameType,
        roomCode: state.roomCode,
        matchKey: mr.matchKey,
        won: Array.isArray(mr.winners) && mr.winners.indexOf(state.sid) !== -1
      }).catch(function () { delete _statsAttempted[guard]; });
    }

    function scheduleSnapshotEmit() {
      if (state.emitScheduled || state.closing || !state.roomCode) return;
      state.emitScheduled = true;
      queueMicrotask(function () {
        state.emitScheduled = false;
        if (state.closing || !state.roomCode) return;
        if (!state.roomMeta || !state.publicState) return;
        maybeRecordStats(state.publicState);
        if (typeof adapter.onSnapshot === 'function') {
          try {
            adapter.onSnapshot(
              {
                roomCode: state.roomCode,
                sid: state.sid,
                isHost: state.isHost,
                meta: state.roomMeta,
                timer: state.roomTimer,
                players: state.roomPlayers || {},
                publicState: state.publicState,
                privateState: state.privateState || {}
              },
              ctxObj()
            );
          } catch (err) {
            console.error('[GamiezRoomBridge] onSnapshot error:', err);
          }
        }
      });
    }

    function stopHostLoops() {
      if (state.hostTickTimer) {
        clearInterval(state.hostTickTimer);
        state.hostTickTimer = null;
      }
      if (state.actionsSub) {
        state.actionsSub.unsubscribe();
        state.actionsSub = null;
      }
    }

    function stopGuestLoops() {
      if (state.failoverTimer) {
        clearInterval(state.failoverTimer);
        state.failoverTimer = null;
      }
    }

    function detachAllSubscriptions() {
      stopHostLoops();
      stopGuestLoops();
      if (state.roomSub) {
        state.roomSub.unsubscribe();
        state.roomSub = null;
      }
      state.rawRoomPlayers = {};
      state.roomPlayers = {};
    }

    async function syncHost(explicitClearActionIds) {
      if (!state.isHost || !state.S || !state.roomCode) return;
      var ctx = ctxObj();
      if (typeof adapter.beforeSync === 'function') {
        adapter.beforeSync(state.S, ctx);
      }

      var bundle = adapter.buildBundle(state.S, ctx);
      if (!bundle) return;

      var clearIds = state.pendingActionIds.splice(0, state.pendingActionIds.length);
      if (Array.isArray(explicitClearActionIds) && explicitClearActionIds.length) {
        clearIds = clearIds.concat(explicitClearActionIds);
      }

      // Immediately update local cache & UI for 0ms host feedback
      state.roomMeta = Object.assign({}, state.roomMeta || { roomCode: state.roomCode, gameType: adapter.gameType, hostSessionId: state.sid }, bundle.metaPatch || {});
      state.roomTimer = bundle.timer || state.roomTimer;
      state.publicState = bundle.publicState || {};
      state.privateState = (bundle.privateStates && bundle.privateStates[state.sid]) || {};

      var normalizedPlayersPatch = undefined;
      // Normalize & merge host player updates onto rawRoomPlayers without overwriting presence timestamps
      if (bundle.playersPatch && typeof bundle.playersPatch === 'object') {
        normalizedPlayersPatch = {};
        var prevRaw = state.rawRoomPlayers || {};
        var nextRaw = Object.assign({}, prevRaw);
        Object.keys(bundle.playersPatch).forEach(function (pid) {
          var patch = bundle.playersPatch[pid];
          if (patch === null) {
            normalizedPlayersPatch[pid] = null;
            delete nextRaw[pid];
          } else if (patch && typeof patch === 'object') {
            var cleanPatch = Object.assign({}, patch);
            if (cleanPatch.score !== undefined) {
              cleanPatch.score = Math.max(0, Number(cleanPatch.score) || 0);
            }
            if (!prevRaw[pid] || !prevRaw[pid].name) {
              cleanPatch = Object.assign(
                {
                  name: String(cleanPatch.name || 'لاعب').trim().slice(0, 30) || 'لاعب',
                  isHost: Boolean(cleanPatch.isHost),
                  isConnected: true,
                  lastSeen: FB.serverTimestamp(),
                  score: 0,
                  status: 'ready',
                  turnOrder: 0
                },
                cleanPatch
              );
              cleanPatch.score = Math.max(0, Number(cleanPatch.score) || 0);
            }
            normalizedPlayersPatch[pid] = cleanPatch;
            var mergedRaw = Object.assign(
              {},
              prevRaw[pid] || {},
              cleanPatch
            );
            if (pid === state.sid) {
              mergedRaw.isConnected = FB.isConnected();
              mergedRaw.lastSeen = FB.serverNow();
            } else if (mergedRaw.lastSeen && typeof mergedRaw.lastSeen === 'object' && mergedRaw.lastSeen['.sv'] === 'timestamp') {
              mergedRaw.lastSeen = FB.serverNow();
            }
            nextRaw[pid] = mergedRaw;
          }
        });
        state.rawRoomPlayers = nextRaw;
        state.roomPlayers = FB.evaluatePlayersPresence(nextRaw).players;
      }

      maybeRecordStats(state.publicState);
      if (typeof adapter.onSnapshot === 'function') {
        adapter.onSnapshot(
          {
            roomCode: state.roomCode,
            sid: state.sid,
            isHost: true,
            meta: state.roomMeta,
            timer: state.roomTimer,
            players: state.roomPlayers || {},
            publicState: state.publicState,
            privateState: state.privateState || {}
          },
          ctxObj()
        );
      }

      var hostStateToSave =
        typeof adapter.serializeState === 'function' ? adapter.serializeState(state.S) : state.S;

      try {
        await FB.RoomRepo.commitHostBundle(state.roomCode, {
          metaPatch: bundle.metaPatch,
          timer: bundle.timer,
          playersPatch: normalizedPlayersPatch,
          publicState: bundle.publicState,
          privateStates: bundle.privateStates,
          hostState: hostStateToSave,
          clearActionIds: clearIds
        });
      } catch (err) {
        console.error('[GamiezRoomBridge] commitHostBundle failed:', err);
        FB.UI.toast('تعذّرت مزامنة حالة الغرفة — جاري إعادة المحاولة', 'warn');
      }
    }

    function startHostLoops() {
      stopGuestLoops();
      stopHostLoops();

      state.actionsSub = FB.RoomRepo.subscribeHostActions(state.roomCode, function (actVal, actionId) {
        if (!state.isHost || !state.S) return;
        var flatAction = Object.assign(
          {},
          actVal.payload || {},
          {
            type: actVal.type,
            id: actVal.playerSessionId,
            round: actVal.round,
            phase: actVal.phase,
            _actionId: actionId,
            _timestamp: actVal.timestamp
          }
        );
        state.pendingActionIds.push(actionId);
        var changed = adapter.handleAction(state.S, flatAction, ctxObj());
        if (changed !== false) {
          syncHost();
        }
      });

      var beat = 0;
      state.hostTickTimer = setInterval(function () {
        if (!state.isHost || !state.S || !state.roomCode) return;
        beat++;
        var shouldSync = false;
        if (typeof adapter.onTick === 'function') {
          shouldSync = Boolean(adapter.onTick(state.S, ctxObj(), beat));
        }
        if (shouldSync) {
          syncHost();
        }
      }, adapter.tickMs || 1000);
    }

    function startGuestLoops() {
      stopHostLoops();
      stopGuestLoops();

      var checking = false;
      var timer = state.failoverTimer = setInterval(async function () {
        if (checking || state.isHost || !state.roomCode || state.closing || !FB.isConnected()) return;
        checking = true;
        var code = state.roomCode;
        function live() {
          return timer === state.failoverTimer && code === state.roomCode && !state.closing && !state.isHost && FB.isConnected();
        }
        try {
          var res = await FB.RoomRepo.attemptHostFailover(
            state.roomCode,
            state.sid,
            adapter.failoverGraceMs || 9000
          );
          // An interrupted private checkpoint read can follow a successful election.
          if (!live()) return;
          if (res && res.alreadyHost && (adapter.hydrateState || adapter.recoverLobbyHost)) {
            res = { promoted: true, hostState: await FB.RoomRepo.readHostState(code) };
          }
          if (live() && res && res.promoted) {
            if (adapter.recoverLobbyHost && (!res.hostState || state.roomMeta.hostSessionId !== state.sid)) return;
            if (adapter.hydrateState) {
              await adapter.hydrateState(res.hostState, ctxObj());
              if (!live()) return;
            }
            var hostCtx = Object.assign(ctxObj(), { isHost: true, hostSid: state.sid });
            state.S = typeof adapter.restoreState === 'function' ? adapter.restoreState(res.hostState, hostCtx) : res.hostState;
            state.isHost = true;
            if (state.roomMeta) state.roomMeta.hostSessionId = state.sid;
            FB.UI.toast('تم نقل إدارة الغرفة إليك تلقائياً ✅', 'ok');
            startHostLoops();
            if (adapter.recoverLobbyHost) FB.saveActiveSession(adapter.gameType, {
              roomCode: code, isHost: true, playerName: state.playerName
            });
            await syncHost();
          }
        } catch (err) {
          // Transient contention or network blip; next tick retries safely
        } finally {
          checking = false;
        }
      }, 2500);
    }

    function subscribeActiveRoom(code) {
      if (state.roomSub) {
        state.roomSub.unsubscribe();
      }
      state.roomSub = FB.RoomRepo.subscribeRoom(code, state.sid, {
        onMeta: function (meta) {
          if (!meta && state.roomCode && !state.closing) {
            FB.clearActiveSession(adapter.gameType);
            detachAllSubscriptions();
            state.roomCode = '';
            FB.UI.setRoomCode('');
            if (typeof adapter.onRoomClosed === 'function') {
              adapter.onRoomClosed('انتهت الغرفة أو تم إغلاقها');
            }
            return;
          }
          if (!meta) return;
          var prevHost = state.roomMeta && state.roomMeta.hostSessionId;
          state.roomMeta = meta;
          if (meta.hostSessionId && prevHost !== meta.hostSessionId) {
            if (state.isHost && meta.hostSessionId !== state.sid) {
              // Step down cleanly if another player legitimately took over during prolonged disconnect
              state.isHost = false;
              stopHostLoops();
              startGuestLoops();
              FB.saveActiveSession(adapter.gameType, {
                roomCode: state.roomCode,
                isHost: false,
                playerName: state.playerName
              });
            }
          }
          scheduleSnapshotEmit();
        },
        onTimer: function (timer) {
          state.roomTimer = timer;
          scheduleSnapshotEmit();
        },
        onPlayers: function (players, _snap, rawPlayers) {
          state.rawRoomPlayers = rawPlayers && typeof rawPlayers === 'object' ? rawPlayers : (players || {});
          state.roomPlayers = players || {};
          scheduleSnapshotEmit();
        },
        onPresenceUpdate: function (evaluatedPlayers, evalMeta) {
          state.roomPlayers = evaluatedPlayers || {};
          if (typeof adapter.onPresenceUpdate === 'function') {
            try {
              adapter.onPresenceUpdate(state.roomPlayers, evalMeta, ctxObj());
            } catch (err) {
              console.error('[GamiezRoomBridge] onPresenceUpdate error:', err);
            }
          }
          scheduleSnapshotEmit();
        },
        onRoomUpdate: typeof adapter.onRoomUpdate === 'function'
          ? function (roomData, meta) {
              try {
                adapter.onRoomUpdate(roomData, meta, ctxObj());
              } catch (err) {
                console.error('[GamiezRoomBridge] onRoomUpdate error:', err);
              }
            }
          : null,
        onPublicState: function (pubState) {
          state.publicState = pubState;
          scheduleSnapshotEmit();
        },
        onPrivateState: function (privState) {
          state.privateState = privState || {};
          scheduleSnapshotEmit();
        }
      });
    }

    async function init() {
      if (state.initialized) return state.sid;
      var info = await FB.init(adapter.gameType);
      state.sid = info.sid;
      if (!adapter.customTopBar) FB.UI.mountTopBar({
        gameTitle: adapter.gameTitle,
        gameIcon: adapter.gameIcon,
        onLeave: function () {
          leaveRoom({ confirmNeeded: true });
        },
        onToggleMute: adapter.onToggleMute,
        isMuted: adapter.isMuted,
        onShowRules: adapter.onShowRules,
        extraButtons: adapter.extraTopButtons
      });
      FB.onReconnect(function () {
        if (state.roomCode && !state.isHost) {
          // Notify host we are connected again
          FB.RoomRepo.submitAction(state.roomCode, {
            type: 'hello',
            round: (state.roomMeta && state.roomMeta.round) || 0,
            phase: (state.roomMeta && state.roomMeta.phase) || 'lobby',
            step: ++state.actionStep,
            dedupeScope: 'step',
            payload: { name: state.playerName, rejoin: true }
          }).catch(function () {});
        } else if (state.roomCode && state.isHost && state.S) {
          syncHost();
        }
      });
      if (global.GamiezAuth && typeof global.GamiezAuth.onChange === 'function') {
        global.GamiezAuth.onChange(function (user) {
          // Sign-out mid-room leaves cleanly. So does a uid CHANGE —
          // e.g. guest upgrading to Google (anonymous sign-out first,
          // new uid): the old seat belongs to the old uid and rules
          // would reject every write from the new one, so leave and
          // let the player rejoin as a fresh seat.
          if (state.roomCode && !state.closing &&
              (!user || (state.sid && user.uid !== state.sid))) {
            FB.UI.toast('تم تسجيل الخروج — خرجت من الغرفة', 'warn');
            leaveRoom({ skipConfirm: true });
          }
        });
      }
      state.initialized = true;
      return state.sid;
    }

    async function createRoom(opts) {
      opts = opts || {};
      await requireAuth();
      detachAllSubscriptions();
      state.closing = false;
      state.isHost = true;
      state.playerName = String(opts.playerName || '').trim() ? String(opts.playerName).trim().slice(0, 24) : preferredName('المضيف');

      state.S = adapter.createInitialState(state.sid, state.playerName, opts);
      var initCtx = ctxObj();
      var initBundle = adapter.buildBundle(state.S, initCtx);

      var created = await FB.RoomRepo.createRoom({
        gameType: adapter.gameType,
        roomCode: opts.roomCode,
        roomCodeLength: adapter.roomCodeLength,
        hostName: state.playerName,
        avatar: opts.avatar,
        color: opts.color,
        settings: (initBundle.metaPatch && initBundle.metaPatch.settings) || {},
        initialPhase: (initBundle.metaPatch && initBundle.metaPatch.phase) || 'lobby',
        initialRound: (initBundle.metaPatch && initBundle.metaPatch.round) || 0,
        initialTimer: initBundle.timer,
        initialPublicState: initBundle.publicState,
        initialHostState:
          typeof adapter.serializeState === 'function' ? adapter.serializeState(state.S) : state.S,
        extraPlayerFields: opts.extraPlayerFields
      });

      state.roomCode = created.roomCode;
      FB.UI.setOnLeave(function () {
        leaveRoom({ confirmNeeded: true });
      });

      // Handle host's own initial hello / join setup if needed
      if (typeof adapter.onHostCreated === 'function') {
        adapter.onHostCreated(state.S, state.sid, state.playerName, ctxObj());
      }

      subscribeActiveRoom(state.roomCode);
      startHostLoops();
      await syncHost();
      return created;
    }

    async function joinRoom(opts) {
      opts = opts || {};
      await requireAuth();
      detachAllSubscriptions();
      state.closing = false;
      state.playerName = String(opts.playerName || '').trim() ? String(opts.playerName).trim().slice(0, 24) : preferredName('لاعب');

      var reqOpts = {
        gameType: adapter.gameType,
        roomCode: opts.roomCode,
        playerName: state.playerName,
        avatar: opts.avatar,
        color: opts.color,
        reconnectOnly: opts.reconnectOnly,
        extraPlayerFields: opts.extraPlayerFields
      };
      var joined = opts.reconnectOnly ? await FB.rejoinRoom(reqOpts) : await FB.RoomRepo.joinRoom(reqOpts);

      state.roomCode = joined.roomCode;
      state.roomMeta = joined.meta;
      FB.UI.setOnLeave(function () {
        leaveRoom({ confirmNeeded: true });
      });

      if (joined.meta && joined.meta.hostSessionId === state.sid) {
        // Recovering our own hosted room (e.g. F5 refresh!)
        var savedHostState = await FB.RoomRepo.readHostState(state.roomCode);
        if (savedHostState) {
          if (adapter.hydrateState) await adapter.hydrateState(savedHostState, ctxObj());
          state.isHost = true;
          state.S =
            typeof adapter.restoreState === 'function'
              ? adapter.restoreState(savedHostState, ctxObj())
              : savedHostState;
          subscribeActiveRoom(state.roomCode);
          startHostLoops();
          adapter.handleAction(
            state.S,
            Object.assign({ type: 'hello', id: state.sid, name: state.playerName, rejoin: true }, opts.helloPayload || {}),
            ctxObj()
          );
          await syncHost();
          return { roomCode: state.roomCode, isHost: true, isRejoin: true };
        }
      }

      state.isHost = false;
      subscribeActiveRoom(state.roomCode);
      startGuestLoops();

      await FB.RoomRepo.submitAction(state.roomCode, {
        type: 'hello',
        round: (joined.meta && joined.meta.round) || 0,
        phase: (joined.meta && joined.meta.phase) || 'lobby',
        step: ++state.actionStep,
        dedupeScope: 'step',
        payload: Object.assign({ name: state.playerName }, opts.helloPayload || {})
      });

      return { roomCode: state.roomCode, isHost: false, isRejoin: joined.isRejoin };
    }

    async function tryAutoRejoin() {
      await init();
      var saved = FB.loadActiveSession(adapter.gameType);
      if (!saved || !saved.roomCode) return false;
      var hashCode =
        typeof location !== 'undefined' ? Helpers.sanitizeRoomCode(location.hash.slice(1)) : '';
      if (hashCode && hashCode !== saved.roomCode) return false;

      // Returning to a room is online play: require Google-or-guest
      // sign-in (a persisted anonymous session resolves instantly and
      // rebinds the same uid, so guest auto-rejoin keeps the seat).
      // Keep the saved session on dismissal/transient auth failure so a
      // later visit can still return to the same seat.
      try {
        await requireAuth();
      } catch (authErr) {
        return false;
      }

      var cancelled = false;
      state.rejoinUi = FB.UI.showRejoinToast(saved.roomCode, function () {
        cancelled = true;
        FB.clearActiveSession(adapter.gameType);
        leaveRoom({ skipConfirm: true });
      });

      try {
        var meta = await FB.RoomRepo.readMeta(saved.roomCode);
        if (cancelled) return false;
        if (!meta || meta.gameType !== adapter.gameType) {
          FB.clearActiveSession(adapter.gameType);
          if (state.rejoinUi) state.rejoinUi.close();
          return false;
        }
        await joinRoom({
          roomCode: saved.roomCode,
          playerName: saved.playerName || 'لاعب',
          reconnectOnly: true
        });
        if (state.rejoinUi) state.rejoinUi.close();
        return true;
      } catch (err) {
        // Only terminal evidence (seat record gone) clears the session;
        // network/transient errors keep it for the next attempt.
        if (err && /انتهت جلستك/.test(String(err.message || err))) {
          FB.clearActiveSession(adapter.gameType);
        }
        if (state.rejoinUi) state.rejoinUi.close();
        return false;
      }
    }

    async function send(action, actionOpts) {
      actionOpts = actionOpts || {};
      if (!state.roomCode) return;
      var fullAction = Object.assign({}, action, { id: state.sid });
      if (state.isHost && state.S) {
        var res = adapter.handleAction(state.S, fullAction, ctxObj());
        if (res !== false) {
          await syncHost();
        }
        return { hostDirect: true };
      }

      var scope = actionOpts.dedupeScope || 'step';
      var stepVal = actionOpts.step !== undefined ? actionOpts.step : ++state.actionStep;
      var payload = Object.assign({}, action);
      delete payload.type;
      delete payload.id;

      return FB.submitGameAction(state.roomCode, {
        type: action.type,
        round: action.round !== undefined ? action.round : (state.roomMeta && state.roomMeta.round) || 0,
        phase: action.phase || (state.roomMeta && state.roomMeta.phase) || 'lobby',
        step: stepVal,
        dedupeScope: scope,
        replaceOnChange: Boolean(actionOpts.replaceOnChange),
        nonce: actionOpts.nonce,
        idempotencyKey: actionOpts.idempotencyKey || actionOpts.actionId,
        actionId: actionOpts.actionId || actionOpts.idempotencyKey,
        payload: payload
      });
    }

    async function leaveRoom(opts) {
      opts = opts || {};
      if (state.rejoinUi) {
        state.rejoinUi.close();
        state.rejoinUi = null;
      }
      var code = state.roomCode;
      if (!code) {
        if (typeof adapter.onLeft === 'function') adapter.onLeft();
        return;
      }
      state.closing = true;
      detachAllSubscriptions();
      state.roomCode = '';
      state.isHost = false;
      state.S = null;
      state.roomMeta = null;
      state.roomTimer = null;
      state.roomPlayers = {};
      state.rawRoomPlayers = {};
      state.publicState = null;
      state.privateState = null;

      await FB.RoomRepo.leaveRoom(code, state.sid, {
        gameType: adapter.gameType,
        removeIfLobby: true
      });
      FB.UI.setOnLeave(null);
      if (typeof adapter.onLeft === 'function') {
        adapter.onLeft();
      }
    }

    return {
      init: init,
      getEngine: function () {
        return FB.getEngine();
      },
      getConnectionHealth: function () {
        return FB.getConnectionHealth();
      },
      createRoom: createRoom,
      joinRoom: joinRoom,
      rejoinRoom: function (opts) {
        return FB.rejoinRoom(Object.assign({ gameType: adapter.gameType }, opts || {}));
      },
      tryAutoRejoin: tryAutoRejoin,
      send: send,
      submitGameAction: send,
      flushPendingActions: function () {
        return FB.flushPendingActions(state.roomCode);
      },
      sync: syncHost,
      leaveRoom: leaveRoom,
      getSid: function () {
        return state.sid || FB.getSid();
      },
      getRoomCode: function () {
        return state.roomCode;
      },
      isHost: function () {
        return state.isHost;
      },
      serverNow: function () {
        return FB.getEstimatedServerNowMs();
      },
      getEstimatedServerNowMs: function () {
        return FB.getEstimatedServerNowMs();
      },
      remainingMs: function () {
        return FB.computeRemainingTimer(state.roomTimer).remainingMs;
      },
      computeRemainingTimer: function () {
        return FB.computeRemainingTimer(state.roomTimer);
      },
      setPhaseTimer: function (opts) {
        return FB.setPhaseTimer(state.roomCode, opts);
      },
      getHostState: function () {
        return state.S;
      },
      getTimer: function () {
        return state.roomTimer;
      },
      getPlayers: function () {
        return state.roomPlayers;
      }
    };
  }

  global.GamiezRoomBridge = {
    create: create,
    showUnavailable: function (local) {
      var notice = document.createElement('aside');
      notice.className = 'game-notice';
      notice.setAttribute('role', 'status');
      notice.innerHTML = '<a href="index.html">كل الألعاب</a>' +
        (local ? 'اللعب متاح على جهاز واحد فقط. ' : 'تعذّر الاتصال باللعبة. اتأكد من الإنترنت. ') +
        '<button type="button">إعادة المحاولة</button>';
      notice.querySelector('button').onclick = function () { location.reload(); };
      document.body.prepend(notice);
      document.querySelectorAll('[data-online-only]').forEach(function (button) {
        button.disabled = true;
      });
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
