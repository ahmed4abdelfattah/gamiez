/**
 * GamiezAuth — Google sign-in OR anonymous guest play for the العابنا
 * hub. Both record stats + leaderboard (guests keyed by anonymous uid).
 *
 * Load order (every page that uses it):
 *   firebase-app-compat, firebase-database-compat, firebase-auth-compat,
 *   js/firebase-config.js, js/gamiez-auth.js
 * (Games additionally load helpers/engine/core/bridge as before; this module
 *  has no dependency on them and must never break a page if Firebase or the
 *  config values are missing — it degrades to a friendly Arabic notice.)
 *
 * Identity: the Firebase Auth uid is the player identity everywhere
 * (room playerSessionId; users/{uid} + leaderboard entries for Google
 * AND guest users — rules allow anonymous tokens on their OWN uid only.
 * A guest identity lives in this browser: clearing site data creates a
 * new guest and orphans the old leaderboard entry.)
 *
 * Guest upgrade: signing in with Google from a guest session signs the
 * anonymous user OUT first, then runs the normal Google flow. The uid
 * changes, so a room seat is NOT carried over (the bridge leaves the
 * room on sign-out / uid change); the player rejoins as a fresh seat.
 * Account linking (linkWithPopup, same uid) was deliberately not used:
 * it fails when the Google account already exists as its own user and
 * would entangle accounts; guest stats stay under the old anonymous uid
 * after upgrade (not merged into the Google account).
 *
 * Device UUID: every device/browser gets one random UUID
 * (crypto.randomUUID), generated once and persisted redundantly in
 * localStorage + a 1-year cookie + IndexedDB mirror, so partial
 * clearing still restores the same id. It is per device/browser,
 * not per account (Google and guest on one device share it), and
 * syncs into users/{uid}/profile.deviceId. Random only — no
 * fingerprinting. Web cannot read a true hardware ID: a new
 * browser/device/incognito profile gets a new UUID.
 *
 * Stats data model:
 *   users/{uid}/profile            { name, photo, provider, deviceId, updatedAt }
 *   users/{uid}/stats/{gameId}     { played, wins }
 *   users/{uid}/totals             { played, wins }
 *   users/{uid}/recorded/{marker}  timestamp (idempotency, pruned to 200)
 *   leaderboard/{scope}/{uid}      { name, photo, wins, played }
 *     scope = 'overall' or a gameId. Aggregate node maintained by the owner
 *     client after each recorded result so top-10 queries stay tiny and
 *     never download the whole users tree.
 */
(function (global) {
  'use strict';

  var GAME_IDS = [
    'village', 'huroof', 'muamara', 'atrash', 'dmaghna-wahda',
    'kelma', 'khalia', 'aila', 'eqlib7', 'liarsbar', 'domino', 'phase10'
  ];
  var GAME_TITLES = {
    village: 'أهل القرية', huroof: 'حروف وثواني', muamara: 'المؤامرة',
    atrash: 'الأطرش', 'dmaghna-wahda': 'دماغنا واحدة',
    kelma: 'حرف بحرف', khalia: 'خلية الحروف', aila: 'عيلة',
    eqlib7: 'اقلب ٧', liarsbar: 'Liar\'s Bar', domino: 'دومنة المحاربين',
    phase10: 'المراحل العشر'
  };
  var MAX_RECORDED_MARKERS = 200;
  var NAME_INPUT_IDS = [
    'playerName', 'nameInput', 'hostName', 'guestName', 'myName', 'pName',
    'onlineName', 'joinName', 'createName', 'name', 'username',
    'playerNameInput', 'olName'
  ];

  /* ───────────────────────── pure logic (Node-testable) ───────────────────────── */

  function isPlaceholder(v) {
    return !v || typeof v !== 'string' || v.indexOf('REPLACE_WITH_') === 0;
  }

  function configReady(cfg) {
    return Boolean(
      cfg && !isPlaceholder(cfg.apiKey) && !isPlaceholder(cfg.projectId) &&
      !isPlaceholder(cfg.authDomain) && cfg.databaseURL
    );
  }

  // RTDB keys cannot contain . # $ [ ] / — sanitize match markers.
  function markerFor(roomCode, matchKey) {
    return String(roomCode || '') + '_' + String(matchKey || '')
      .replace(/[.#$\[\]\/]/g, '-')
      .slice(0, 120);
  }

  function num(v) {
    var n = Number(v);
    return isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  /**
   * Apply one finished-match result to a users/{uid} node value.
   * Returns { changed, node } — changed=false (node untouched) when the
   * marker already exists, which is what makes recording exactly-once
   * across refresh / rematch / host failover / two tabs: the caller runs
   * this inside an RTDB transaction on users/{uid}, so concurrent tabs
   * serialize and only the first one increments.
   */
  function applyResult(node, opts) {
    var marker = markerFor(opts.roomCode, opts.matchKey);
    var cur = node && typeof node === 'object' ? node : {};
    var recorded = cur.recorded && typeof cur.recorded === 'object' ? cur.recorded : {};
    if (recorded[marker]) {
      return { changed: false, node: node || null, marker: marker };
    }
    var next = JSON.parse(JSON.stringify(cur));
    if (!next.stats || typeof next.stats !== 'object') next.stats = {};
    var g = next.stats[opts.gameId] && typeof next.stats[opts.gameId] === 'object'
      ? next.stats[opts.gameId] : { played: 0, wins: 0 };
    g.played = num(g.played) + 1;
    g.wins = num(g.wins) + (opts.won ? 1 : 0);
    next.stats[opts.gameId] = g;
    var t = next.totals && typeof next.totals === 'object'
      ? next.totals : { played: 0, wins: 0 };
    t.played = num(t.played) + 1;
    t.wins = num(t.wins) + (opts.won ? 1 : 0);
    next.totals = t;
    if (!next.recorded || typeof next.recorded !== 'object') next.recorded = {};
    next.recorded[marker] = opts.now || Date.now();
    // Prune oldest markers so the node stays bounded.
    var keys = Object.keys(next.recorded);
    if (keys.length > MAX_RECORDED_MARKERS) {
      keys.sort(function (a, b) { return num(next.recorded[a]) - num(next.recorded[b]); });
      var excess = keys.length - MAX_RECORDED_MARKERS;
      for (var i = 0; i < excess; i++) delete next.recorded[keys[i]];
    }
    return { changed: true, node: next, marker: marker };
  }

  function winRate(e) {
    var p = num(e && e.played);
    return p > 0 ? num(e.wins) / p : 0;
  }

  /** Rank: wins desc, then win-rate desc, then fewer played, then name. */
  function rankEntries(entries) {
    return (entries || []).slice().sort(function (a, b) {
      if (num(b.wins) !== num(a.wins)) return num(b.wins) - num(a.wins);
      var wr = winRate(b) - winRate(a);
      if (wr !== 0) return wr;
      if (num(a.played) !== num(b.played)) return num(a.played) - num(b.played);
      return String(a.name || '').localeCompare(String(b.name || ''), 'ar');
    });
  }

  function initials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '؟';
    if (parts.length === 1) return parts[0].slice(0, 2);
    return parts[0].charAt(0) + parts[1].charAt(0);
  }

  /** Anonymous (guest) user? Works for real Firebase users and mocks. */
  function isAnonymousUser(user) {
    if (!user) return false;
    if (user.isAnonymous === true) return true;
    var pd = user.providerData || [];
    return pd.length > 0 && pd.every(function (p) {
      return !p || p.providerId === 'anonymous';
    }) && !user.email;
  }

  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  function isUuid(v) {
    return typeof v === 'string' && UUID_RE.test(v);
  }

  /** Random UUID v4. Prefers crypto.randomUUID, then getRandomValues. */
  function generateUuid() {
    var c = typeof global.crypto !== 'undefined' ? global.crypto : null;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    var bytes = new Array(16);
    if (c && typeof c.getRandomValues === 'function') {
      var buf = new Uint8Array(16);
      c.getRandomValues(buf);
      for (var i = 0; i < 16; i++) bytes[i] = buf[i];
    } else {
      for (var j = 0; j < 16; j++) bytes[j] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant
    var hex = bytes.map(function (b) {
      return (b < 16 ? '0' : '') + b.toString(16);
    }).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' +
      hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var Pure = {
    GAME_IDS: GAME_IDS,
    GAME_TITLES: GAME_TITLES,
    configReady: configReady,
    markerFor: markerFor,
    applyResult: applyResult,
    rankEntries: rankEntries,
    winRate: winRate,
    initials: initials,
    isAnonymousUser: isAnonymousUser,
    isUuid: isUuid,
    generateUuid: generateUuid,
    esc: esc
  };

  /* ───────────────────────── runtime state ───────────────────────── */

  var _user = null;            // firebase User or null
  var _profile = null;         // users/{uid}/profile cache
  var _ready = false;          // first auth-state callback seen
  var _readyWaiters = [];
  var _listeners = [];
  var _initStarted = false;
  var _db = null;
  var _auth = null;
  var _localRecorded = {};     // in-page guard, server marker is the real one
  var _namePromptShownFor = '';

  function cfg() {
    return global.GAMIEZ_FIREBASE_CONFIG || {};
  }

  function isConfigured() {
    return configReady(cfg());
  }

  function isGuestUser(user) { return isAnonymousUser(user || _user); }
  function isGoogleUser(user) {
    var u = user || _user;
    return Boolean(u) && !isAnonymousUser(u);
  }

  var GUEST_NAME_KEY = 'gz-guest-name';
  function storedGuestName() {
    try {
      if (typeof localStorage === 'undefined') return '';
      var rec = storedGuestProfile();
      return String(localStorage.getItem(GUEST_NAME_KEY) ||
        localStorage.getItem('tr-name') || (rec && rec.name) || '').trim().slice(0, 24);
    } catch (e) { return ''; }
  }
  function storeGuestName(name) {
    var n = String(name || '').trim().slice(0, 24);
    if (!n) return;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(GUEST_NAME_KEY, n);
        localStorage.setItem('tr-name', n);
      }
    } catch (e) {}
  }
  // Guest identity lives in this browser: Firebase Auth LOCAL
  // persistence (indexedDB) keeps the same anonymous uid across
  // visits/pages/PWA, and this local record mirrors uid+name so a
  // returning guest is recognized immediately (badge + name) even
  // before the profile sync returns. Clearing site data = new guest.
  var GUEST_PROFILE_KEY = 'gz-guest-profile';
  function storedGuestProfile() {
    try {
      if (typeof localStorage === 'undefined') return null;
      var v = JSON.parse(localStorage.getItem(GUEST_PROFILE_KEY) || 'null');
      return v && typeof v === 'object' ? v : null;
    } catch (e) { return null; }
  }
  function rememberGuest(user, name) {
    if (!user || !isAnonymousUser(user)) return;
    var prev = storedGuestProfile();
    var same = prev && prev.uid === user.uid;
    var rec = {
      uid: user.uid,
      name: String(name || user.displayName ||
        (same ? prev.name : '') || storedGuestName() || '').trim().slice(0, 24),
      deviceId: deviceId(),
      createdAt: same && prev.createdAt ? prev.createdAt : Date.now(),
      lastSeenAt: Date.now()
    };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(GUEST_PROFILE_KEY, JSON.stringify(rec));
      }
    } catch (e) {}
    if (rec.name) storeGuestName(rec.name);
  }
  function forgetGuest() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(GUEST_PROFILE_KEY);
      }
    } catch (e) {}
  }

  /* ───────────────────────── device UUID ─────────────────────────
   * One random UUID per device/browser, generated once. Stored in
   * localStorage (primary), a 1-year cookie, and an IndexedDB
   * mirror — if one store is cleared the others restore it.
   * Survives guest sign-out/upgrade (it identifies the device,
   * not the account). */
  var DEVICE_ID_KEY = 'gz-device-id';
  var _deviceId = '';

  function deviceIdFromCookie() {
    try {
      if (typeof document === 'undefined') return '';
      var parts = String(document.cookie || '').split(';');
      for (var i = 0; i < parts.length; i++) {
        var kv = parts[i].trim().split('=');
        if (kv[0] === DEVICE_ID_KEY && isUuid(kv[1])) return kv[1];
      }
    } catch (e) {}
    return '';
  }

  function persistDeviceId(id) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(DEVICE_ID_KEY, id);
      }
    } catch (e) {}
    try {
      if (typeof document !== 'undefined') {
        var secure = typeof location !== 'undefined' &&
          location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = DEVICE_ID_KEY + '=' + id +
          '; Max-Age=' + (365 * 24 * 60 * 60) +
          '; Path=/; SameSite=Lax' + secure;
      }
    } catch (e) {}
    // IndexedDB mirror is written by restoreDeviceIdFromIdb() after
    // it checks for an older surviving UUID — writing here first
    // would overwrite the mirror we are trying to restore from.
  }

  function idbDeviceId(writeValue) {
    return new Promise(function (resolve) {
      try {
        if (typeof global.indexedDB === 'undefined') return resolve('');
        var req = global.indexedDB.open('gamiez-device', 1);
        req.onupgradeneeded = function () {
          req.result.createObjectStore('kv');
        };
        req.onerror = function () { resolve(''); };
        req.onsuccess = function () {
          try {
            var db = req.result;
            var tx = db.transaction('kv', writeValue ? 'readwrite' : 'readonly');
            var store = tx.objectStore('kv');
            var op = writeValue
              ? store.put(writeValue, DEVICE_ID_KEY)
              : store.get(DEVICE_ID_KEY);
            op.onsuccess = function () {
              resolve(isUuid(op.result) ? op.result : '');
            };
            op.onerror = function () { resolve(''); };
          } catch (e) { resolve(''); }
        };
      } catch (e) { resolve(''); }
    });
  }

  /** This device's UUID — stable across visits/games/hub/PWA. */
  function deviceId() {
    if (isUuid(_deviceId)) return _deviceId;
    var id = '';
    try {
      if (typeof localStorage !== 'undefined') {
        id = localStorage.getItem(DEVICE_ID_KEY) || '';
      }
    } catch (e) {}
    if (!isUuid(id)) id = deviceIdFromCookie();
    if (!isUuid(id)) {
      var rec = storedGuestProfile();
      if (rec && isUuid(rec.deviceId)) id = rec.deviceId;
    }
    if (!isUuid(id)) id = generateUuid();
    _deviceId = id;
    persistDeviceId(id);
    return id;
  }

  // If localStorage+cookie were cleared but the IndexedDB mirror
  // survived, adopt the original UUID (only when this visit had to
  // mint a fresh one and nothing references it yet).
  function restoreDeviceIdFromIdb() {
    var minted = deviceId();
    idbDeviceId(null).then(function (stored) {
      if (isUuid(stored) && stored !== minted) {
        _deviceId = stored;
        persistDeviceId(stored);
        if (isGuestUser(_user)) rememberGuest(_user, storedGuestName());
        if (_user) syncProfile(null);
        renderControls();
      } else {
        idbDeviceId(minted); // mirror current id (new or confirmed)
      }
    }).catch(function () {});
  }

  // Name the player already typed into a game page (before the gate
  // opened), so guest sign-in never asks twice.
  function typedNameOnPage() {
    if (typeof document === 'undefined') return '';
    for (var i = 0; i < NAME_INPUT_IDS.length; i++) {
      var input = document.getElementById(NAME_INPUT_IDS[i]);
      if (input && 'value' in input && String(input.value).trim()) {
        return String(input.value).trim().slice(0, 24);
      }
    }
    return '';
  }

  function notify() {
    for (var i = 0; i < _listeners.length; i++) {
      try { _listeners[i](_user, _profile); } catch (e) {}
    }
    renderControls();
    prefillNameInputs();
  }

  function markReady() {
    if (_ready) return;
    _ready = true;
    var waiters = _readyWaiters.splice(0);
    waiters.forEach(function (fn) { try { fn(_user); } catch (e) {} });
  }

  function whenReady() {
    init();
    if (_ready) return Promise.resolve(_user);
    return new Promise(function (resolve) { _readyWaiters.push(resolve); });
  }

  function init() {
    if (_initStarted) return;
    _initStarted = true;
    restoreDeviceIdFromIdb(); // ensure this device has its UUID
    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
          renderControls();
          prefillNameInputs();
        });
      }
    }
    if (!isConfigured() || typeof global.firebase === 'undefined' ||
        typeof global.firebase.auth !== 'function') {
      // Not configured yet (placeholders) or SDK missing: stay signed-out,
      // never throw. Online gating will explain in Arabic.
      markReady();
      renderControls();
      return;
    }
    try {
      if (!global.firebase.apps || !global.firebase.apps.length) {
        global.firebase.initializeApp(cfg());
      }
      _auth = global.firebase.auth();
      // Explicit LOCAL persistence: same guest (anonymous uid) is
      // recognized on every visit in this browser, not per-tab/session.
      try {
        var Persistence = global.firebase.auth.Auth &&
          global.firebase.auth.Auth.Persistence;
        if (Persistence && typeof _auth.setPersistence === 'function') {
          _auth.setPersistence(Persistence.LOCAL).catch(function () {});
        }
      } catch (e) {}
      _db = typeof global.firebase.database === 'function'
        ? global.firebase.database() : null;
      // Complete a redirect sign-in if we are returning from one.
      _auth.getRedirectResult().then(function (res) {
        if (res && res.user) handleSignedIn(res);
      }).catch(function (err) {
        showAuthError(err);
      });
      _auth.onAuthStateChanged(function (user) {
        _user = user || null;
        if (!_user) _profile = null;
        if (isGuestUser(_user)) rememberGuest(_user, storedGuestName());
        markReady();
        notify();
        if (_user) syncProfile(null); // guests too: name -> leaderboard
      });
    } catch (e) {
      markReady();
      renderControls();
    }
  }

  function providerIdOf(user) {
    if (user && user.providerData && user.providerData.length) {
      return user.providerData[0].providerId || '';
    }
    return '';
  }

  /**
   * Persist/merge users/{uid}/profile from the Google profile. Never
   * overwrite a stored name/photo with empty values; if we still have no
   * name, ask the player once.
   */
  function syncProfile(extra) {
    if (!_user || !_db) return Promise.resolve(null);
    var uid = _user.uid;
    var ref = _db.ref('users/' + uid + '/profile');
    return ref.transaction(function (cur) {
      var next = cur && typeof cur === 'object' ? cur : {};
      var name = (extra && extra.name) || _user.displayName ||
        (isGuestUser(_user) ? storedGuestName() : '') || next.name || '';
      var photo = (extra && extra.photo) || _user.photoURL || next.photo || '';
      next.name = String(name).slice(0, 60);
      next.photo = String(photo).slice(0, 500);
      next.provider = isGuestUser(_user) ? 'anonymous'
        : (providerIdOf(_user) || next.provider || '');
      next.deviceId = deviceId();
      next.updatedAt = Date.now();
      return next;
    }).then(function (res) {
      _profile = (res && res.snapshot && res.snapshot.val()) || _profile;
      // Games prefill their (id-less) name inputs from localStorage 'tr-name'.
      try {
        if (_profile && _profile.name && typeof localStorage !== 'undefined') {
          localStorage.setItem('tr-name', _profile.name.slice(0, 24));
        }
      } catch (e) {}
      if (isGuestUser(_user)) {
        rememberGuest(_user, _profile && _profile.name);
      }
      notify();
      maybePromptForName();
      return _profile;
    }).catch(function () { return null; });
  }

  function displayName() {
    if (isGuestUser(_user)) {
      return (_profile && _profile.name) || (_user && _user.displayName) ||
        storedGuestName() || '';
    }
    return (_profile && _profile.name) || (_user && _user.displayName) || '';
  }

  function photoURL() {
    return (_profile && _profile.photo) || (_user && _user.photoURL) || '';
  }

  function maybePromptForName() {
    if (!_user || isGuestUser(_user) || displayName()) return;
    if (_namePromptShownFor === _user.uid) return;
    _namePromptShownFor = _user.uid;
    promptForName();
  }

  /* ───────────────────────── sign-in / out ───────────────────────── */

  function makeProvider() {
    return new global.firebase.auth.GoogleAuthProvider();
  }

  var PROVIDER_LABELS = { google: 'جوجل', guest: 'كضيف' };

  function authErrorMessage(err, kind) {
    var code = (err && err.code) || '';
    var label = PROVIDER_LABELS[kind] || 'الحساب';
    if (!isConfigured()) {
      return 'تسجيل الدخول لسه مش مفعّل على الموقع — صاحب الموقع لازم يكمّل إعداد Firebase الأول.';
    }
    if (global.navigator && global.navigator.onLine === false) return 'اتصل بالإنترنت عشان تسجّل دخولك.';
    if (code === 'auth/not-configured') return 'تعذّر تحميل خدمة الدخول. اتأكد من الاتصال وحدّث الصفحة.';
    switch (code) {
      case 'auth/operation-not-allowed':
        return kind === 'guest'
          ? 'الدخول كضيف لسه مش مفعّل من إعدادات الموقع. جرّب الدخول بجوجل.'
          : 'الدخول بـ' + label + ' لسه مش مفعّل من إعدادات الموقع. جرّب طريقة دخول تانية.';
      case 'auth/unauthorized-domain':
        return 'نطاق الموقع مش مضاف في إعدادات Firebase (Authorized domains) — بلّغ صاحب الموقع.';
      case 'auth/popup-closed-by-user':
      case 'auth/cancelled-popup-request':
        return 'اتقفلت نافذة تسجيل الدخول قبل ما تكمّل. جرّب تاني.';
      case 'auth/account-exists-with-different-credential':
        return 'الإيميل ده مسجل قبل كده بطريقة دخول تانية — ادخل بنفس الطريقة الأولى.';
      case 'auth/network-request-failed':
        return 'مفيش اتصال بالإنترنت — اتأكد من الشبكة وجرّب تاني.';
      case 'auth/user-disabled':
        return 'الحساب ده موقوف.';
      default:
        return kind === 'guest'
          ? 'حصلت مشكلة في الدخول كضيف. جرّب تاني بعد شوية.'
          : 'حصلت مشكلة في تسجيل الدخول بـ' + label + '. جرّب تاني بعد شوية.';
    }
  }

  function showAuthError(err, kind) {
    var msg = authErrorMessage(err, kind);
    var el = typeof document !== 'undefined' && document.getElementById('gz-auth-error');
    if (el) {
      el.textContent = msg;
      el.hidden = false;
    }
    return msg;
  }

  function handleSignedIn(result) {
    _user = (result && result.user) || _user;
    if (isGuestUser(_user)) {
      // Adopt the name already typed on the page (or a stored guest
      // name); prompt only when we truly have none (e.g. hub nav).
      var name = typedNameOnPage() || storedGuestName();
      if (name) {
        storeGuestName(name);
        if (!_user.displayName && typeof _user.updateProfile === 'function') {
          _user.updateProfile({ displayName: name }).catch(function () {});
        }
        syncProfile({ name: name });
        notify();
      } else if (typeof document !== 'undefined') {
        // No typed/stored name: ask once and wait, so room creation
        // uses this name instead of a fallback.
        notify();
        return new Promise(function (resolve) {
          promptForName(function () { resolve(_user); });
        });
      }
      return Promise.resolve(_user);
    }
    return syncProfile(null).then(function () { return _user; });
  }

  function signIn(kind) {
    init();
    if (!isConfigured() || !_auth) {
      var err = new Error('auth-not-configured');
      err.code = 'auth/not-configured';
      showAuthError(err, kind);
      return Promise.reject(err);
    }
    if (kind === 'guest') {
      if (isGuestUser(_user)) return Promise.resolve(_user);
      return _auth.signInAnonymously()
        .then(handleSignedIn)
        .catch(function (err) { showAuthError(err, kind); throw err; });
    }
    // Google sign-in. From a guest session this is an upgrade: sign the
    // anonymous user out FIRST (uid changes; room seat not carried —
    // see header). If the Google popup is then cancelled, the player
    // is simply signed out and can re-enter as a (new-uid) guest.
    if (isGuestUser(_user) && typeof global.confirm === 'function' &&
        !global.confirm('تسجيلك بجوجل هيقفل جلسة الضيف على المتصفح ده، ونتائجك وترتيبك كضيف هيفضلوا باسم الضيف ومش هيتنقلوا لحساب جوجل. تكمل؟')) {
      var cancelErr = new Error('sign-in-cancelled');
      cancelErr.code = 'auth/cancelled-by-user';
      return Promise.reject(cancelErr);
    }
    var start = isGuestUser(_user)
      ? _auth.signOut().then(function () {
          forgetGuest(); _user = null; _profile = null; notify();
        })
      : Promise.resolve();
    var provider = makeProvider(kind);
    return start.then(function () { return _auth.signInWithPopup(provider); })
      .then(handleSignedIn)
      .catch(function (err) {
        var code = (err && err.code) || '';
        // Popup blocked / unsupported environment (mobile in-app browsers):
        // fall back to redirect. The page reloads and getRedirectResult()
        // in init() completes the sign-in.
        if (code === 'auth/popup-blocked' ||
            code === 'auth/operation-not-supported-in-this-environment' ||
            code === 'auth/web-storage-unsupported') {
          return _auth.signInWithRedirect(provider);
        }
        showAuthError(err, kind);
        throw err;
      });
  }

  function signOut() {
    init();
    if (!_auth) return Promise.resolve();
    if (isGuestUser(_user) && typeof global.confirm === 'function' &&
        !global.confirm('إنت داخل كضيف، وهويتك وترتيبك في لوحة الشرف محفوظين على المتصفح ده بس. لو خرجت، الدخول الجاي كضيف هيبقى بهوية جديدة وترتيبك الحالي مش هيكمل معاك. تخرج برضه؟')) {
      return Promise.resolve();
    }
    var wasGuest = isGuestUser(_user);
    return _auth.signOut().then(function () {
      if (wasGuest) forgetGuest();
      _user = null;
      _profile = null;
      notify();
    });
  }

  /* ───────────────────────── sign-in gate modal ───────────────────────── */

  var _gateResolve = null;
  var _gateReject = null;

  function providerButtonsHtml() {
    return '' +
      '<button type="button" class="gz-provider-btn gz-provider-google" data-provider="google">' +
        '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.6 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>' +
        '<span>تسجيل الدخول بجوجل</span></button>' +
      '<p class="gz-auth-option-note">حساب كامل — نتائجك تتحفظ وتظهر في لوحة الشرف 🏆</p>' +
      '<button type="button" class="gz-provider-btn gz-provider-guest" data-provider="guest">' +
        '<span aria-hidden="true">👤</span><span>العب كضيف</span></button>' +
      '<p class="gz-auth-option-note">دخول فوري من غير حساب — نتائجك تتحفظ باسمك في لوحة الشرف على الجهاز ده 🏆</p>';
  }

  function ensureGate() {
    var host = document.getElementById('gz-auth-gate');
    if (host) return host;
    host = document.createElement('div');
    host.id = 'gz-auth-gate';
    host.className = 'gz-auth-gate';
    host.hidden = true;
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-modal', 'true');
    host.setAttribute('aria-label', 'تسجيل الدخول');
    host.innerHTML =
      '<div class="gz-auth-card" dir="rtl">' +
        '<button type="button" class="gz-auth-close" aria-label="إغلاق">✕</button>' +
        '<div class="gz-auth-ico" aria-hidden="true">🎮</div>' +
        '<h2 class="gz-auth-title">العب أونلاين</h2>' +
        '<p class="gz-auth-sub">اختار طريقة الدخول: حساب جوجل، أو العب كضيف على طول — نتائجك هتتحفظ في لوحة الشرف في الحالتين.</p>' +
        '<div class="gz-auth-providers">' + providerButtonsHtml() + '</div>' +
        '<p id="gz-auth-error" class="gz-auth-error" role="alert" hidden></p>' +
        '<p class="gz-auth-note">اللعب على جهاز واحد شغال من غير تسجيل.</p>' +
      '</div>';
    document.body.appendChild(host);
    host.querySelector('.gz-auth-close').addEventListener('click', closeGate);
    host.addEventListener('click', function (ev) {
      if (ev.target === host) closeGate();
    });
    host.querySelectorAll('[data-provider]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var kind = btn.getAttribute('data-provider');
        setGateBusy(true);
        signIn(kind).then(function (user) {
          setGateBusy(false);
          host.hidden = true;
          if (_gateResolve) _gateResolve(user);
          _gateResolve = _gateReject = null;
        }).catch(function () {
          setGateBusy(false);
        });
      });
    });
    return host;
  }

  function setGateBusy(busy) {
    var host = document.getElementById('gz-auth-gate');
    if (!host) return;
    host.querySelectorAll('[data-provider]').forEach(function (b) {
      b.disabled = busy;
    });
  }

  function closeGate() {
    var host = document.getElementById('gz-auth-gate');
    if (host) host.hidden = true;
    if (_gateReject) {
      var err = new Error('sign-in-cancelled');
      err.code = 'auth/cancelled-by-user';
      _gateReject(err);
    }
    _gateResolve = _gateReject = null;
  }

  function openGate() {
    if (typeof document === 'undefined') {
      return Promise.reject(new Error('sign-in-required'));
    }
    var host = ensureGate();
    var errEl = document.getElementById('gz-auth-error');
    if (errEl) errEl.hidden = true;
    host.hidden = false;
    return new Promise(function (resolve, reject) {
      _gateResolve = resolve;
      _gateReject = reject;
    });
  }

  /**
   * Gate for online play: resolves with the signed-in user (Google or
   * guest), or prompts with the two-option modal and resolves after
   * either sign-in. Rejects if the player dismisses the modal or
   * sign-in is not configured yet.
   */
  function requireSignIn() {
    return whenReady().then(function () {
      if (_user) return _user;
      if (!isConfigured()) {
        var err = new Error(authErrorMessage(null));
        err.code = 'auth/not-configured';
        if (typeof document !== 'undefined') {
          openGate().catch(function () {});
          showAuthError(err);
        }
        throw err;
      }
      return openGate();
    });
  }

  /* ───────────────────────── display-name prompt (missing name) ───────────────────────── */

  function promptForName(onSave) {
    if (typeof document === 'undefined' || document.getElementById('gz-name-prompt')) return;
    var host = document.createElement('div');
    host.id = 'gz-name-prompt';
    host.className = 'gz-auth-gate';
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-modal', 'true');
    host.setAttribute('aria-label', 'اسم العرض');
    host.innerHTML =
      '<div class="gz-auth-card" dir="rtl">' +
        '<div class="gz-auth-ico" aria-hidden="true">👋</div>' +
        '<h2 class="gz-auth-title">اسمك إيه في اللعبة؟</h2>' +
        '<p class="gz-auth-sub">ده الاسم اللي هيظهر لصحابك في الغرفة.</p>' +
        '<input id="gz-name-input" class="gz-auth-input" type="text" maxlength="30" ' +
          'placeholder="اكتب اسمك" autocomplete="name">' +
        '<button type="button" id="gz-name-save" class="gz-provider-btn gz-name-save">حفظ والمتابعة</button>' +
      '</div>';
    document.body.appendChild(host);
    var input = host.querySelector('#gz-name-input');
    input.focus();
    function save() {
      var name = input.value.trim().slice(0, 30);
      if (!name) { input.focus(); return; }
      host.remove();
      if (isGuestUser(_user)) storeGuestName(name);
      syncProfile({ name: name }); // guest name shows in leaderboard
      if (_user && typeof _user.updateProfile === 'function') {
        _user.updateProfile({ displayName: name }).catch(function () {});
      }
      notify();
      if (typeof onSave === 'function') onSave(name);
    }
    host.querySelector('#gz-name-save').addEventListener('click', save);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') save();
    });
  }

  /* ───────────────────────── auth control (nav / topbar) ───────────────────────── */

  function avatarHtml(size) {
    var photo = isGuestUser(_user) ? '' : photoURL();
    var name = displayName() || (isGuestUser(_user) ? 'ضيف' : 'لاعب');
    if (photo) {
      return '<img class="gz-auth-avatar" src="' + esc(photo) + '" alt="" ' +
        'referrerpolicy="no-referrer" width="' + size + '" height="' + size + '">';
    }
    return '<span class="gz-auth-avatar gz-auth-initials" aria-hidden="true">' +
      esc(initials(name)) + '</span>';
  }

  function deviceChipHtml() {
    var id = deviceId();
    return '<button type="button" class="gz-auth-device" data-gz-device ' +
      'title="معرّف الجهاز: ' + esc(id) + ' — اضغط للنسخ" ' +
      'aria-label="معرّف الجهاز ' + esc(id) + '، اضغط للنسخ">' +
      '<span aria-hidden="true">📱</span>' +
      '<span class="gz-auth-device-id" dir="ltr">' + esc(id.slice(0, 8)) + '…</span></button>';
  }

  function controlHtml() {
    if (_user && isGuestUser(_user)) {
      return '<span class="gz-auth-user">' + avatarHtml(28) +
        '<span class="gz-auth-name">' + esc(displayName() || 'ضيف') + '</span>' +
        '<span class="gz-auth-guest-badge">ضيف</span></span>' +
        deviceChipHtml() +
        '<button type="button" class="gz-auth-btn gz-auth-upgrade" data-gz-upgrade>سجّل بجوجل</button>' +
        '<button type="button" class="gz-auth-btn gz-auth-signout" data-gz-signout>خروج</button>';
    }
    if (_user) {
      return '<span class="gz-auth-user">' + avatarHtml(28) +
        '<span class="gz-auth-name">' + esc(displayName() || 'لاعب') + '</span></span>' +
        deviceChipHtml() +
        '<button type="button" class="gz-auth-btn gz-auth-signout" data-gz-signout>خروج</button>';
    }
    return '<button type="button" class="gz-auth-btn gz-auth-signin" data-gz-signin>' +
      'تسجيل الدخول</button>';
  }

  function renderControls() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('[data-gz-auth-control]').forEach(function (el) {
      el.innerHTML = controlHtml();
      var inBtn = el.querySelector('[data-gz-signin]');
      if (inBtn) inBtn.addEventListener('click', function () {
        openGate().catch(function () {});
      });
      var outBtn = el.querySelector('[data-gz-signout]');
      if (outBtn) outBtn.addEventListener('click', function () { signOut(); });
      var devBtn = el.querySelector('[data-gz-device]');
      if (devBtn) devBtn.addEventListener('click', function () {
        var id = deviceId();
        var done = function () {
          var label = devBtn.querySelector('.gz-auth-device-id');
          if (label) {
            label.textContent = 'تم النسخ ✓';
            setTimeout(function () { renderControls(); }, 1500);
          }
        };
        if (global.navigator && global.navigator.clipboard &&
            global.navigator.clipboard.writeText) {
          global.navigator.clipboard.writeText(id).then(done).catch(done);
        } else if (typeof global.prompt === 'function') {
          global.prompt('معرّف الجهاز (انسخه):', id);
        }
      });
      var upBtn = el.querySelector('[data-gz-upgrade]');
      if (upBtn) upBtn.addEventListener('click', function () {
        // Upgrade = sign out anonymous, then Google (seat not carried).
        signIn('google').catch(function () {});
      });
    });
  }

  function mountControl(el) {
    if (!el) return;
    el.setAttribute('data-gz-auth-control', '');
    el.classList.add('gz-auth-control');
    init();
    renderControls();
  }

  function prefillNameInputs() {
    if (typeof document === 'undefined' || !_user) return;
    var name = displayName();
    if (!name) return;
    NAME_INPUT_IDS.forEach(function (id) {
      var input = document.getElementById(id);
      if (input && 'value' in input && !input.value.trim()) {
        input.value = name.slice(0, 24);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
  }

  /* ───────────────────────── stats recording ───────────────────────── */

  function writeLeaderboardEntries(uid, node) {
    if (!_db || !node) return Promise.resolve();
    var name = (node.profile && node.profile.name) || displayName() || 'لاعب';
    var photo = (node.profile && node.profile.photo) || photoURL() || '';
    var updates = {};
    var totals = node.totals || { played: 0, wins: 0 };
    updates['leaderboard/overall/' + uid] = {
      name: String(name).slice(0, 60), photo: String(photo).slice(0, 500),
      wins: num(totals.wins), played: num(totals.played)
    };
    GAME_IDS.forEach(function (gid) {
      var s = node.stats && node.stats[gid];
      if (s && num(s.played) > 0) {
        updates['leaderboard/' + gid + '/' + uid] = {
          name: String(name).slice(0, 60), photo: String(photo).slice(0, 500),
          wins: num(s.wins), played: num(s.played)
        };
      }
    });
    return _db.ref().update(updates).catch(function () {});
  }

  /**
   * Record a finished online match for the signed-in player, exactly once.
   * opts: { gameId, roomCode, matchKey, won }
   * Resolves { recorded: boolean } — false when already recorded.
   */
  function recordResult(opts) {
    init();
    if (!_user || !_db || !opts || GAME_IDS.indexOf(opts.gameId) === -1) {
      return Promise.resolve({ recorded: false });
    }
    var marker = markerFor(opts.roomCode, opts.matchKey);
    if (_localRecorded[marker]) return Promise.resolve({ recorded: false });
    _localRecorded[marker] = true;
    var uid = _user.uid;
    var changed = false;
    return _db.ref('users/' + uid).transaction(function (cur) {
      var res = applyResult(cur, {
        gameId: opts.gameId, roomCode: opts.roomCode,
        matchKey: opts.matchKey, won: Boolean(opts.won), now: Date.now()
      });
      changed = res.changed;
      // Returning undefined aborts; return current value to commit nothing
      // new but still succeed — abort is cleaner and cheaper.
      return res.changed ? res.node : undefined;
    }).then(function (tx) {
      var node = tx && tx.snapshot ? tx.snapshot.val() : null;
      if (changed && node) {
        return writeLeaderboardEntries(uid, node)
          .then(function () { return { recorded: true }; });
      }
      return { recorded: false };
    }).catch(function () {
      delete _localRecorded[marker]; // allow a later retry on real failure
      return { recorded: false };
    });
  }

  /* ───────────────────────── leaderboard queries ───────────────────────── */

  /**
   * Live top-10 for a scope ('overall' or gameId). Fetches the 50 highest
   * by wins via the indexed query, then applies exact tie-breaks client-side.
   * cb({ top: [...10], fetched: [...] }) — entries carry uid.
   * Returns an unsubscribe function.
   */
  function watchLeaderboard(scope, cb) {
    init();
    if (!_db) {
      cb({ top: [], fetched: [], error: 'not-configured' });
      return function () {};
    }
    var query = _db.ref('leaderboard/' + scope)
      .orderByChild('wins').limitToLast(50);
    var handler = function (snap) {
      var entries = [];
      snap.forEach(function (child) {
        var v = child.val() || {};
        entries.push({
          uid: child.key, name: v.name || 'لاعب', photo: v.photo || '',
          wins: num(v.wins), played: num(v.played)
        });
      });
      var ranked = rankEntries(entries);
      cb({ top: ranked.slice(0, 10), fetched: ranked });
    };
    var errHandler = function (err) {
      cb({ top: [], fetched: [], error: (err && err.code) || 'error' });
    };
    query.on('value', handler, errHandler);
    return function () { query.off('value', handler); };
  }

  /** Own entry + approximate rank (1 + players with strictly more wins,
   *  or equal wins and better tie-break within the fetched window). */
  function myLeaderboardEntry(scope) {
    init();
    if (!_user || !_db) return Promise.resolve(null);
    var uid = _user.uid;
    return _db.ref('leaderboard/' + scope + '/' + uid).once('value')
      .then(function (snap) {
        var v = snap.val();
        if (!v) return null;
        var mine = {
          uid: uid, name: v.name || displayName() || 'لاعب',
          photo: v.photo || photoURL() || '',
          wins: num(v.wins), played: num(v.played)
        };
        return _db.ref('leaderboard/' + scope)
          .orderByChild('wins').startAt(mine.wins + 1)
          .once('value')
          .then(function (above) {
            mine.rank = above.numChildren() + 1;
            mine.rankApprox = true; // ties broken by win-rate may shift ±
            return mine;
          })
          .catch(function () { return mine; });
      })
      .catch(function () { return null; });
  }

  /* ───────────────────────── public API ───────────────────────── */

  var api = {
    init: init,
    whenReady: whenReady,
    isConfigured: isConfigured,
    isSignedIn: function () { return Boolean(_user); },
    isGuest: function () { return isGuestUser(_user); },
    isGoogleUser: function () { return isGoogleUser(_user); },
    currentUser: function () { return _user; },
    uid: function () { return _user ? _user.uid : null; },
    deviceId: deviceId,
    displayName: displayName,
    photoURL: photoURL,
    profile: function () { return _profile; },
    signIn: signIn,
    signOut: signOut,
    requireSignIn: requireSignIn,
    openGate: openGate,
    mountControl: mountControl,
    recordResult: recordResult,
    watchLeaderboard: watchLeaderboard,
    myLeaderboardEntry: myLeaderboardEntry,
    onChange: function (fn) {
      if (typeof fn === 'function') {
        _listeners.push(fn);
        init();
        if (_ready) { try { fn(_user, _profile); } catch (e) {} }
      }
    },
    GAME_IDS: GAME_IDS,
    GAME_TITLES: GAME_TITLES,
    _pure: Pure
  };

  global.GamiezAuth = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  // Auto-init in the browser so nav/topbar controls and redirect results
  // work without each page wiring it up.
  if (typeof document !== 'undefined') init();
})(typeof window !== 'undefined' ? window : globalThis);
