/**
 * Core Firebase Platform Wrapper + Shared Shell UI.
 * Delegates RTDB transport, clock sync, presence, offline queue, rejoinRoom(), and
 * 4-state connection health cleanly to FirebaseRealtimeEngine (js/firebase-realtime-engine.js).
 */
(function (global) {
  'use strict';

  var Helpers = global.GamiezHelpers;
  var Engine = global.FirebaseRealtimeEngine;
  if (!Helpers || !Engine) {
    throw new Error('GamiezFirebase requires js/firebase-helpers.js and js/firebase-realtime-engine.js.');
  }

  var _gameType = 'platform';
  var _engine = null;
  var _connectionListeners = [];
  var _wasConnectedOnce = false;
  var _wasDisconnected = false;
  var _okBannerTimer = null;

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

  function getEngine(gameType) {
    if (gameType) _gameType = String(gameType);
    if (!_engine) {
      _engine = new Engine({ gameType: _gameType });
      _engine.onConnectionHealthChange(function (health) {
        updateConnectionUI(health);
        for (var i = 0; i < _connectionListeners.length; i++) {
          try {
            _connectionListeners[i](health);
          } catch (e) {}
        }
      });
    } else if (gameType) {
      _engine._gameType = _gameType;
    }
    return _engine;
  }

  async function init(gameType) {
    var eng = getEngine(gameType);
    var res = await eng.init(_gameType);
    updateConnectionUI(eng.getConnectionHealth());
    return res;
  }

  /* ──────────────── Room Repository (Delegated to FirebaseRealtimeEngine) ──────────────── */
  var RoomRepo = {
    createRoom: async function (opts) {
      var res = await getEngine(opts && opts.gameType).createRoom(opts);
      setRoomCodeUI(res.roomCode);
      return res;
    },
    joinRoom: async function (opts) {
      var res = await getEngine(opts && opts.gameType).joinRoom(opts);
      setRoomCodeUI(res.roomCode);
      return res;
    },
    rejoinRoom: async function (opts) {
      var res = await getEngine(opts && opts.gameType).rejoinRoom(opts);
      if (res && res.rejoined && res.roomCode) {
        setRoomCodeUI(res.roomCode);
      }
      return res;
    },
    subscribeRoom: function (roomCode, sid, handlers) {
      return getEngine().subscribeRoom(roomCode, sid, handlers);
    },
    subscribeHostActions: function (roomCode, onAction) {
      return getEngine().subscribeHostActions(roomCode, onAction);
    },
    readHostState: function (roomCode) {
      return getEngine().readHostState(roomCode);
    },
    commitHostBundle: function (roomCode, bundle) {
      return getEngine().commitHostBundle(roomCode, bundle);
    },
    submitAction: function (roomCode, opts) {
      return getEngine().submitGameAction(roomCode, opts);
    },
    attemptHostFailover: function (roomCode, mySid, graceMs) {
      return getEngine().attemptHostFailover(roomCode, mySid, graceMs);
    },
    leaveRoom: async function (roomCode, mySid, opts) {
      setRoomCodeUI('');
      var res = await getEngine().leaveRoom(roomCode, mySid, opts);
      updateConnectionUI(getEngine().getConnectionHealth());
      return res;
    },
    readMeta: function (roomCode) {
      return getEngine().readMeta(roomCode);
    },
    rawDb: function () {
      return getEngine()._db;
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
    var titleHtml = '<span class="gz-brand-title">' + Helpers.esc(opts.gameTitle || 'العابنا') + '</span>';

    var actionsHtml = '';
    if (typeof opts.onToggleMute === 'function') {
      actionsHtml +=
        '<button type="button" id="gz-mute-btn" class="gz-top-btn" aria-label="كتم أو تشغيل الصوت">' +
        (opts.isMuted ? '🔇' : '🔊') +
        '<span class="gz-menu-lbl">الصوت</span></button>';
    }
    if (typeof opts.onShowRules === 'function') {
      actionsHtml +=
        '<button type="button" id="gz-rules-btn" class="gz-top-btn" aria-label="قواعد اللعبة">❓<span class="gz-menu-lbl">قواعد اللعبة</span></button>';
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
    /* One visible row: back, title, connection, avatar, exit, options.
       Everything else (room code, sound, rules, account) lives in the
       options menu. */
    header.innerHTML =
      '<a href="index.html" id="gz-home-link" class="gz-home-link" title="العودة لكل الألعاب" aria-label="العودة لباقي الألعاب">🏠 <span class="gz-home-txt">الألعاب</span></a>' +
      '<div class="gz-brand">' +
      iconHtml +
      titleHtml +
      '</div>' +
      '<span id="gz-conn-pill" class="gz-conn-pill is-connected" aria-live="polite">' +
      '<span class="gz-conn-dot" aria-hidden="true"></span>' +
      '<span id="gz-conn-txt">' +
      Helpers.esc(Engine.CONNECTION_LABELS.connected) +
      '</span>' +
      '</span>' +
      '<span id="gz-auth-avatar-slot" data-gz-auth-avatar class="gz-auth-avatar-slot"></span>' +
      '<button type="button" id="gz-leave-btn" class="gz-top-btn gz-leave-btn" hidden>خروج</button>' +
      '<div class="gz-options-wrap">' +
      '<button type="button" id="gz-options-btn" class="gz-top-btn gz-options-btn" aria-label="خيارات" aria-haspopup="true" aria-expanded="false" aria-controls="gz-options-menu">⋮</button>' +
      '<div id="gz-options-menu" class="gz-options-menu" role="menu" hidden>' +
      '<button type="button" id="gz-room-pill" class="gz-room-pill" hidden aria-label="نسخ كود الغرفة ورابط الدعوة" title="اضغط لنسخ رابط الدعوة">' +
      '<span class="gz-room-lbl">كود الغرفة</span>' +
      '<b id="gz-room-code-val" dir="ltr"></b>' +
      '<span class="gz-room-copy" id="gz-room-copy-ico">📋</span>' +
      '</button>' +
      actionsHtml +
      '<span id="gz-auth-slot" data-gz-auth-control class="gz-auth-control"></span>' +
      '</div>' +
      '</div>';

    var optionsBtn = document.getElementById('gz-options-btn');
    var optionsMenu = document.getElementById('gz-options-menu');
    function closeOptions() {
      if (!optionsMenu || optionsMenu.hidden) return;
      optionsMenu.hidden = true;
      if (optionsBtn) optionsBtn.setAttribute('aria-expanded', 'false');
    }
    if (optionsBtn && optionsMenu) {
      optionsBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var open = optionsMenu.hidden;
        optionsMenu.hidden = !open;
        optionsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      optionsMenu.addEventListener('click', function (ev) {
        if (ev.target.closest('#gz-mute-btn')) return; // keep open to see state
        if (ev.target.closest('button')) closeOptions();
      });
      document.addEventListener('click', function (ev) {
        if (!optionsMenu.hidden && !ev.target.closest('.gz-options-wrap')) closeOptions();
      });
      document.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') closeOptions();
      });
    }

    var homeLink = document.getElementById('gz-home-link');
    if (homeLink) {
      homeLink.addEventListener('click', function () {
        getEngine().clearSession(_gameType);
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
          navigator.clipboard.writeText(invite).then(done, done);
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
    if (global.GamiezAuth && typeof global.GamiezAuth.mountControl === 'function') {
      global.GamiezAuth.mountControl(document.getElementById('gz-auth-slot'));
    }
    updateConnectionUI(getEngine().getConnectionHealth());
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

  function updateConnectionUI(healthOrState, detailOpt) {
    if (typeof document === 'undefined') return;
    var health =
      healthOrState && typeof healthOrState === 'object'
        ? healthOrState
        : {
            state: healthOrState || 'connected',
            label: Engine.CONNECTION_LABELS[healthOrState || 'connected'] || Engine.CONNECTION_LABELS.connected,
            detail: detailOpt || Engine.CONNECTION_LABELS[healthOrState || 'connected'] || ''
          };
    var state = health.state || 'connected';
    var label = health.label || Engine.CONNECTION_LABELS[state] || Engine.CONNECTION_LABELS.connected;

    var pill = document.getElementById('gz-conn-pill');
    var txt = document.getElementById('gz-conn-txt');
    var banner = document.getElementById('gz-net-banner');

    if (pill) pill.className = 'gz-conn-pill is-' + state;
    if (txt) txt.textContent = label;

    if (state === 'connected') {
      _wasConnectedOnce = true;
    }

    if (banner) {
      if (_okBannerTimer) {
        clearTimeout(_okBannerTimer);
        _okBannerTimer = null;
      }
      if (state === 'offline' || state === 'reconnecting' || state === 'weak') {
        if (_wasConnectedOnce || state === 'offline' || state === 'weak' || _engine._activeRoomCode) {
          _wasDisconnected = true;
          banner.className = 'gz-net-banner is-' + state;
          banner.textContent = health.detail || label;
          banner.hidden = false;
        }
      } else if (_wasDisconnected) {
        _wasDisconnected = false;
        banner.className = 'gz-net-banner is-restored';
        banner.textContent = Engine.CONNECTION_LABELS.connected;
        banner.hidden = false;
        _okBannerTimer = setTimeout(function () {
          if (getEngine().getConnectionHealth().state === 'connected') {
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

  function presenceDotEl(isOnline) {
    if (typeof document === 'undefined') return null;
    var s = document.createElement('span');
    s.className = 'gz-presence-dot ' + (isOnline !== false ? 'is-on' : 'is-off');
    s.setAttribute('aria-hidden', 'true');
    return s;
  }

  function offlineBadgeEl(isOnline, compact) {
    if (typeof document === 'undefined' || isOnline !== false) return null;
    var b = document.createElement('span');
    b.className = 'gz-offline-badge' + (compact ? ' is-compact' : '');
    b.setAttribute('dir', 'ltr');
    b.setAttribute('data-presence', 'offline');
    b.setAttribute('aria-label', 'Offline (غير متصل)');
    b.setAttribute('title', 'Offline — غير متصل');
    b.textContent = 'Offline';
    return b;
  }

  function presenceDotHtml(isOnline) {
    return (
      '<span class="gz-presence-dot ' +
      (isOnline !== false ? 'is-on' : 'is-off') +
      '" aria-hidden="true"></span>'
    );
  }

  function offlineBadgeHtml(isOnline, compact) {
    if (isOnline !== false) return '';
    return (
      '<span class="gz-offline-badge' +
      (compact ? ' is-compact' : '') +
      '" dir="ltr" data-presence="offline" aria-label="Offline (غير متصل)" title="Offline — غير متصل">Offline</span>'
    );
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
      if (btn) btn.innerHTML = (_uiState.isMuted ? '🔇' : '🔊') + '<span class="gz-menu-lbl">الصوت</span>';
    },
    setConnectionState: updateConnectionUI,
    toast: showToast,
    showRejoinToast: showRejoinToast,
    presenceDotEl: presenceDotEl,
    offlineBadgeEl: offlineBadgeEl,
    presenceDotHtml: presenceDotHtml,
    offlineBadgeHtml: offlineBadgeHtml
  };

  global.GamiezFirebase = {
    init: init,
    getEngine: getEngine,
    getSid: function () {
      return getEngine().getSessionId();
    },
    refreshAuthIdentity: function () {
      return getEngine().syncAuthIdentity();
    },
    serverNow: function () {
      return getEngine().getEstimatedServerNowMs();
    },
    getEstimatedServerNowMs: function () {
      return getEngine().getEstimatedServerNowMs();
    },
    remainingMs: function (timerObj) {
      return getEngine().remainingMs(timerObj);
    },
    computeRemainingTimer: function (timerObj) {
      return getEngine().computeRemainingTimer(timerObj);
    },
    setPhaseTimer: function (roomCode, opts) {
      return getEngine().setPhaseTimer(roomCode, opts);
    },
    serverTimestamp: function () {
      return getEngine().serverTimestamp();
    },
    getOffsetMs: function () {
      return getEngine().getServerTimeOffsetMs();
    },
    getServerTimeOffsetMs: function () {
      return getEngine().getServerTimeOffsetMs();
    },
    isConnected: function () {
      return getEngine().isConnected();
    },
    getConnectionState: function () {
      return getEngine().getConnectionHealth().state;
    },
    getConnectionHealth: function () {
      return getEngine().getConnectionHealth();
    },
    sendHeartbeat: function () {
      return getEngine().sendHeartbeatNow();
    },
    sendHeartbeatNow: function () {
      return getEngine().sendHeartbeatNow();
    },
    isPlayerOnline: function (player, playerSid) {
      return getEngine().isPlayerOnline(player, playerSid);
    },
    evaluateRoomPresence: function (playersMap) {
      return getEngine().evaluatePlayersPresence(playersMap);
    },
    evaluatePlayersPresence: function (playersMap) {
      return getEngine().evaluatePlayersPresence(playersMap);
    },
    onConnectionChange: function (fn) {
      if (typeof fn === 'function') _connectionListeners.push(fn);
    },
    onConnectionHealthChange: function (fn) {
      if (typeof fn === 'function') _connectionListeners.push(fn);
    },
    onReconnect: function (fn) {
      getEngine().onReconnect(fn);
    },
    saveActiveSession: function (gameType, data) {
      getEngine().saveSession(data, gameType);
    },
    loadActiveSession: function (gameType) {
      return getEngine().loadSession(gameType);
    },
    clearActiveSession: function (gameType) {
      getEngine().clearSession(gameType);
    },
    rejoinRoom: function (opts) {
      return RoomRepo.rejoinRoom(opts);
    },
    submitGameAction: function (roomCode, opts) {
      return RoomRepo.submitAction(roomCode, opts);
    },
    flushPendingActions: function (roomCode) {
      return getEngine().flushPendingActions(roomCode);
    },
    configurePresence: function (code, sid) {
      getEngine().configurePresence(code, sid);
    },
    RoomRepo: RoomRepo,
    UI: UI,
    get _queue() {
      return getEngine()._actionQueue;
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
