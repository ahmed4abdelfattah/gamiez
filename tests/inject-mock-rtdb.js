(function () {
  'use strict';

  var BASE = 'http://127.0.0.1:8787';
  var initCfg = window.__MOCK_RTDB_INIT__ || {};
  var deviceSkewMs = Number(initCfg.deviceClockSkewMs || 0) || 0;
  if (deviceSkewMs !== 0) {
    var origDateNow = Date.now.bind(Date);
    Date.now = function () {
      return origDateNow() + deviceSkewMs;
    };
  }
  var clockOffsetMs = initCfg.clockOffsetMs !== undefined
    ? (Number(initCfg.clockOffsetMs) || 0)
    : (deviceSkewMs ? -deviceSkewMs : 0);
  var latencyMs = Number(initCfg.latencyMs || 0) || 0;
  var isOnline = initCfg.offline ? false : true;
  var mockNavOnline = initCfg.browserOffline ? false : true;
  try {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: function () { return mockNavOnline; }
    });
  } catch (e) {}
  var clientId = initCfg.clientId || null;

  var sse = null;
  var infoConnListeners = [];
  var infoSkewListeners = [];
  var pathListeners = []; // { id, path, event, cb, lastJson, prevChildren, seq }
  var nextListenerId = 1;
  var writeLog = [];

  function normPath(p) {
    return String(p || '').split('/').filter(Boolean).join('/');
  }

  function lastSeg(p) {
    var segs = normPath(p).split('/').filter(Boolean);
    return segs.length ? segs[segs.length - 1] : null;
  }

  function clone(v) {
    if (v === null || v === undefined || typeof v !== 'object') return v;
    return JSON.parse(JSON.stringify(v));
  }

  function makeSnapshot(key, val) {
    var stored = clone(val === undefined ? null : val);
    return {
      key: key || null,
      val: function () {
        return clone(stored);
      },
      exists: function () {
        return stored !== null && stored !== undefined;
      },
      child: function (sub) {
        var cur = stored;
        var segs = normPath(sub).split('/').filter(Boolean);
        for (var i = 0; i < segs.length; i++) {
          cur = cur && typeof cur === 'object' && segs[i] in cur ? cur[segs[i]] : null;
        }
        return makeSnapshot(segs.length ? segs[segs.length - 1] : key, cur);
      }
    };
  }

  function sleep(ms) {
    return ms > 0
      ? new Promise(function (resolve) { setTimeout(resolve, ms); })
      : Promise.resolve();
  }

  async function apiGet(path) {
    var cid = clientId || 'anon';
    var res = await fetch(BASE + '/state?path=' + encodeURIComponent(path) + '&clientId=' + encodeURIComponent(cid));
    if (!res.ok) throw new Error('MOCK_RTDB_GET_FAILED');
    return res.json();
  }

  var opChain = Promise.resolve();

  function apiPost(opPayload) {
    if (!isOnline && opPayload.op !== 'disconnect') {
      return Promise.reject(new Error('DISCONNECTED'));
    }
    var run = opChain.catch(function () {}).then(async function () {
      if (latencyMs > 0) await sleep(latencyMs);
      if (!isOnline && opPayload.op !== 'disconnect') {
        throw new Error('DISCONNECTED');
      }
      var res = await fetch(BASE + '/op', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ clientId: clientId || 'anon' }, opPayload))
      });
      if (!res.ok) throw new Error('MOCK_RTDB_POST_FAILED');
      var json = await res.json();
      writeLog.push({ op: opPayload.op, path: opPayload.path, ts: Date.now() });
      return json;
    });
    opChain = run.catch(function () {});
    return run;
  }

  async function syncListener(entry) {
    if (!isOnline) return;
    var seq = ++entry.seq;
    try {
      var data = await apiGet(entry.path);
      if (seq !== entry.seq || entry.removed) return;
      var val = data.val;
      if (entry.event === 'value') {
        var json = JSON.stringify(val === undefined ? null : val);
        if (!entry.initialized || json !== entry.lastJson) {
          entry.initialized = true;
          entry.lastJson = json;
          entry.cb(makeSnapshot(lastSeg(entry.path), val));
        }
      } else if (entry.event === 'child_added' || entry.event === 'child_changed') {
        var obj = val && typeof val === 'object' ? val : {};
        var keys = Object.keys(obj);
        if (!entry.prevChildren) entry.prevChildren = {};
        if (entry.event === 'child_added') {
          for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var serialized = JSON.stringify(obj[k]);
            if (!(k in entry.prevChildren)) {
              entry.prevChildren[k] = serialized;
              entry.cb(makeSnapshot(k, obj[k]));
            }
          }
          // Prune deleted keys so future re-add fires child_added again
          Object.keys(entry.prevChildren).forEach(function (ok) {
            if (!(ok in obj)) delete entry.prevChildren[ok];
          });
        } else {
          for (var j = 0; j < keys.length; j++) {
            var ck = keys[j];
            var curSer = JSON.stringify(obj[ck]);
            if (ck in entry.prevChildren && entry.prevChildren[ck] !== curSer) {
              entry.prevChildren[ck] = curSer;
              entry.cb(makeSnapshot(ck, obj[ck]));
            } else if (!(ck in entry.prevChildren)) {
              entry.prevChildren[ck] = curSer;
            }
          }
          Object.keys(entry.prevChildren).forEach(function (ok) {
            if (!(ok in obj)) delete entry.prevChildren[ok];
          });
        }
      }
    } catch (e) {}
  }

  function syncAllPathListeners() {
    if (!isOnline) return;
    var snapshotList = pathListeners.slice();
    for (var i = 0; i < snapshotList.length; i++) {
      syncListener(snapshotList[i]);
    }
  }

  function openSse() {
    if (sse) {
      try { sse.close(); } catch (e) {}
      sse = null;
    }
    if (!isOnline) return;
    sse = new EventSource(BASE + '/events?clientId=' + encodeURIComponent(clientId || 'anon'));
    sse.addEventListener('rev', function () {
      syncAllPathListeners();
    });
  }

  function notifyInfoConn() {
    infoConnListeners.slice().forEach(function (fn) {
      try { fn(makeSnapshot('connected', isOnline)); } catch (e) {}
    });
  }

  function notifyInfoSkew() {
    infoSkewListeners.slice().forEach(function (fn) {
      try { fn(makeSnapshot('serverTimeOffset', clockOffsetMs)); } catch (e) {}
    });
  }

  function makeRef(rawPath) {
    var path = normPath(rawPath);
    return {
      key: lastSeg(path),
      child: function (sub) {
        return makeRef(path ? path + '/' + normPath(sub) : normPath(sub));
      },
      on: function (event, cb) {
        if (path === '.info/connected') {
          if (infoConnListeners.indexOf(cb) < 0) infoConnListeners.push(cb);
          Promise.resolve().then(function () {
            try { cb(makeSnapshot('connected', isOnline)); } catch (e) {}
          });
          return cb;
        }
        if (path === '.info/serverTimeOffset') {
          if (infoSkewListeners.indexOf(cb) < 0) infoSkewListeners.push(cb);
          Promise.resolve().then(function () {
            try { cb(makeSnapshot('serverTimeOffset', clockOffsetMs)); } catch (e) {}
          });
          return cb;
        }
        var entry = {
          id: nextListenerId++,
          path: path,
          event: event,
          cb: cb,
          initialized: false,
          lastJson: '',
          prevChildren: null,
          seq: 0,
          removed: false
        };
        pathListeners.push(entry);
        Promise.resolve().then(function () {
          if (!entry.removed) syncListener(entry);
        });
        return cb;
      },
      off: function (event, cb) {
        if (path === '.info/connected') {
          infoConnListeners = infoConnListeners.filter(function (x) { return cb && x !== cb; });
          return;
        }
        if (path === '.info/serverTimeOffset') {
          infoSkewListeners = infoSkewListeners.filter(function (x) { return cb && x !== cb; });
          return;
        }
        pathListeners = pathListeners.filter(function (e) {
          var match = e.path === path && (!event || e.event === event) && (!cb || e.cb === cb);
          if (match) e.removed = true;
          return !match;
        });
      },
      once: async function () {
        if (path === '.info/connected') return makeSnapshot('connected', isOnline);
        if (path === '.info/serverTimeOffset') return makeSnapshot('serverTimeOffset', clockOffsetMs);
        if (latencyMs > 0) await sleep(latencyMs);
        if (!isOnline) throw new Error('DISCONNECTED');
        var data = await apiGet(path);
        return makeSnapshot(lastSeg(path), data.val);
      },
      set: async function (val) {
        await apiPost({ op: 'set', path: path, value: val });
        syncAllPathListeners();
      },
      update: async function (updates) {
        await apiPost({ op: 'update', path: path, value: updates });
        syncAllPathListeners();
      },
      remove: async function () {
        await apiPost({ op: 'remove', path: path });
        syncAllPathListeners();
      },
      transaction: async function (updateFn) {
        if (!isOnline) throw new Error('DISCONNECTED');
        for (var attempt = 0; attempt < 10; attempt++) {
          var curData = await apiGet(path);
          var curVal = curData.val === undefined ? null : curData.val;
          var nextVal = updateFn(clone(curVal));
          if (nextVal === undefined) {
            return { committed: false, snapshot: makeSnapshot(lastSeg(path), curVal) };
          }
          var res = await apiPost({
            op: 'cas',
            path: path,
            expectedJson: JSON.stringify(curVal),
            value: nextVal
          });
          if (res.committed) {
            syncAllPathListeners();
            return { committed: true, snapshot: makeSnapshot(lastSeg(path), res.val) };
          }
        }
        return { committed: false, snapshot: makeSnapshot(lastSeg(path), null) };
      },
      onDisconnect: function () {
        return {
          set: function (val) {
            return fetch(BASE + '/op', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clientId: clientId || 'anon', op: 'registerDisconnect', path: path, value: val })
            }).catch(function () {});
          },
          cancel: function () {
            return fetch(BASE + '/op', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clientId: clientId || 'anon', op: 'cancelDisconnect', path: path })
            }).catch(function () {});
          }
        };
      }
    };
  }

  window.__MOCK_RTDB__ = {
    setClockOffset: function (ms) {
      clockOffsetMs = Number(ms) || 0;
      notifyInfoSkew();
    },
    setLatency: function (ms) {
      latencyMs = Math.max(0, Number(ms) || 0);
    },
    simulateBrowserOffline: function (offline) {
      mockNavOnline = !offline;
      try {
        window.dispatchEvent(new Event(offline ? 'offline' : 'online'));
      } catch (e) {}
    },
    setOffline: async function (offline) {
      var next = !offline;
      if (isOnline === next) return;
      isOnline = next;
      if (!isOnline) {
        notifyInfoConn();
        await opChain.catch(function () {});
        if (sse) {
          try { sse.close(); } catch (e) {}
          sse = null;
        }
        try {
          await fetch(BASE + '/op', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientId: clientId || 'anon', op: 'disconnect' })
          });
        } catch (e) {}
      } else {
        openSse();
        notifyInfoConn();
        syncAllPathListeners();
      }
    },
    getWriteLog: function () {
      return writeLog.slice();
    },
    getClientId: function () {
      return clientId;
    }
  };

  window.__FIREBASE_TEST_ADAPTER__ = async function (_config, _gameType, sid) {
    if (!clientId) clientId = sid;
    openSse();
    return {
      db: {
        ref: function (path) { return makeRef(path); },
        goOnline: function () { window.__MOCK_RTDB__.setOffline(false); },
        goOffline: function () { window.__MOCK_RTDB__.setOffline(true); }
      },
      ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } }
    };
  };
})();
