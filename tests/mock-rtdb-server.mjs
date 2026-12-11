#!/usr/bin/env node
import http from 'node:http';

const PORT = Number(process.env.MOCK_RTDB_PORT || 8787);

let db = {};
let rev = 1;
const sseClients = new Map(); // clientId -> Set<ServerResponse>
const disconnectOps = new Map(); // clientId -> Map<path, { path, value }>
let accessLog = [];
let writeLog = [];

function splitPath(p) {
  return String(p || '').split('/').filter(Boolean);
}

function joinPath(base, rel) {
  return [...splitPath(base), ...splitPath(rel)].join('/');
}

function deepClone(v) {
  if (v === null || v === undefined || typeof v !== 'object') return v;
  return JSON.parse(JSON.stringify(v));
}

function resolveServerValues(val, now) {
  if (val === null || val === undefined) return null;
  if (typeof val !== 'object') return val;
  if (val['.sv'] === 'timestamp') return now;
  if (Array.isArray(val)) {
    const resolvedItems = val.map((x) => resolveServerValues(x, now));
    let lastIdx = -1;
    for (let i = 0; i < resolvedItems.length; i++) {
      if (resolvedItems[i] !== null && resolvedItems[i] !== undefined) lastIdx = i;
    }
    if (lastIdx < 0) return null; // RTDB drops empty [] and all-null arrays
    let hasHole = false;
    for (let i = 0; i <= lastIdx; i++) {
      if (resolvedItems[i] === null || resolvedItems[i] === undefined) {
        hasHole = true;
        break;
      }
    }
    if (!hasHole) return resolvedItems.slice(0, lastIdx + 1);
    // Real RTDB converts sparse arrays with null holes into object maps
    const objOut = {};
    for (let i = 0; i < resolvedItems.length; i++) {
      if (resolvedItems[i] !== null && resolvedItems[i] !== undefined) {
        objOut[String(i)] = resolvedItems[i];
      }
    }
    return objOut;
  }
  const out = {};
  for (const k of Object.keys(val)) {
    if (!k || /[.#$\[\]\/]/.test(k)) {
      throw new Error('INVALID_RTDB_KEY: ' + k);
    }
    const child = resolveServerValues(val[k], now);
    if (child !== undefined && child !== null) out[k] = child;
  }
  return Object.keys(out).length === 0 ? null : out;
}

function getAtPath(root, p) {
  const segs = splitPath(p);
  let cur = root;
  for (const s of segs) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return null;
    if (!(s in cur)) return null;
    cur = cur[s];
  }
  return cur === undefined ? null : deepClone(cur);
}

function setAtPath(root, p, val, now) {
  const segs = splitPath(p);
  const resolved = resolveServerValues(val, now);
  if (!segs.length) {
    db = resolved && typeof resolved === 'object' ? resolved : {};
    return;
  }
  const parents = [root];
  let cur = root;
  for (let i = 0; i < segs.length - 1; i++) {
    const k = segs[i];
    if (!cur[k] || typeof cur[k] !== 'object') {
      if (resolved === null || resolved === undefined) return;
      cur[k] = {};
    }
    cur = cur[k];
    parents.push(cur);
  }
  const last = segs[segs.length - 1];
  if (resolved === null || resolved === undefined) {
    delete cur[last];
    for (let i = segs.length - 2; i >= 0; i--) {
      if (Object.keys(parents[i + 1]).length === 0) {
        delete parents[i][segs[i]];
      } else {
        break;
      }
    }
  } else {
    cur[last] = resolved;
  }
}

function broadcastRev() {
  const frame = `event: rev\ndata: ${JSON.stringify({ rev })}\n\n`;
  for (const set of sseClients.values()) {
    for (const res of set) {
      try {
        res.write(frame);
      } catch (e) {}
    }
  }
}

function fireDisconnects(clientId) {
  const opsMap = disconnectOps.get(clientId);
  if (!opsMap || opsMap.size === 0) return false;
  const now = Date.now();
  for (const op of opsMap.values()) {
    setAtPath(db, op.path, op.value, now);
    writeLog.push({ clientId, op: 'onDisconnect', path: op.path, ts: now });
  }
  disconnectOps.delete(clientId);
  rev++;
  broadcastRev();
  return true;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, code, data) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }

  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { ok: true, rev });
  }

  if (req.method === 'POST' && url.pathname === '/reset') {
    db = {};
    disconnectOps.clear();
    accessLog = [];
    writeLog = [];
    rev++;
    broadcastRev();
    return sendJson(res, 200, { ok: true, rev });
  }

  if (req.method === 'GET' && url.pathname === '/audit') {
    return sendJson(res, 200, { rev, accessLog, writeLog, db });
  }

  if (req.method === 'GET' && url.pathname === '/events') {
    const clientId = url.searchParams.get('clientId') || 'anon';
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    if (!sseClients.has(clientId)) sseClients.set(clientId, new Set());
    sseClients.get(clientId).add(res);
    res.write(`event: rev\ndata: ${JSON.stringify({ rev })}\n\n`);

    req.on('close', () => {
      const set = sseClients.get(clientId);
      if (set) {
        set.delete(res);
        if (set.size === 0) {
          sseClients.delete(clientId);
          fireDisconnects(clientId);
        }
      }
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/state') {
    const p = url.searchParams.get('path') || '';
    const clientId = url.searchParams.get('clientId') || 'anon';
    const norm = splitPath(p).join('/');
    if (norm.includes('privateState')) {
      accessLog.push({ clientId, path: norm, ts: Date.now() });
    }
    return sendJson(res, 200, { rev, val: getAtPath(db, norm) });
  }

  if (req.method === 'POST' && url.pathname === '/op') {
    let body;
    try {
      body = await readJson(req);
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: 'invalid json' });
    }
    const { clientId = 'anon', op, path = '', value, expectedJson } = body;
    const norm = splitPath(path).join('/');
    const now = Date.now();

    if (op === 'set') {
      setAtPath(db, norm, value, now);
      writeLog.push({
        clientId,
        op,
        path: norm,
        ts: now,
        ...(norm.includes('/actions/') ? { value: deepClone(value) } : {})
      });
      rev++;
      broadcastRev();
      return sendJson(res, 200, { ok: true, rev, val: getAtPath(db, norm) });
    }

    if (op === 'update') {
      const updates = value && typeof value === 'object' ? value : {};
      for (const rel of Object.keys(updates)) {
        setAtPath(db, joinPath(norm, rel), updates[rel], now);
      }
      writeLog.push({ clientId, op, path: norm, keys: Object.keys(updates), ts: now });
      rev++;
      broadcastRev();
      return sendJson(res, 200, { ok: true, rev });
    }

    if (op === 'remove') {
      setAtPath(db, norm, null, now);
      writeLog.push({ clientId, op, path: norm, ts: now });
      rev++;
      broadcastRev();
      return sendJson(res, 200, { ok: true, rev });
    }

    if (op === 'cas') {
      const cur = getAtPath(db, norm);
      const curJson = JSON.stringify(cur === undefined ? null : cur);
      if (curJson !== expectedJson) {
        return sendJson(res, 200, { ok: true, committed: false, conflict: true, rev, val: cur });
      }
      setAtPath(db, norm, value, now);
      writeLog.push({ clientId, op: 'cas', path: norm, ts: now });
      rev++;
      broadcastRev();
      return sendJson(res, 200, { ok: true, committed: true, rev, val: getAtPath(db, norm) });
    }

    if (op === 'registerDisconnect') {
      if (!disconnectOps.has(clientId)) disconnectOps.set(clientId, new Map());
      disconnectOps.get(clientId).set(norm, { path: norm, value });
      return sendJson(res, 200, { ok: true, rev });
    }

    if (op === 'cancelDisconnect') {
      const map = disconnectOps.get(clientId);
      if (map) {
        map.delete(norm);
        for (const k of [...map.keys()]) {
          if (k === norm || k.startsWith(norm + '/')) map.delete(k);
        }
      }
      return sendJson(res, 200, { ok: true, rev });
    }

    if (op === 'disconnect') {
      const fired = fireDisconnects(clientId);
      return sendJson(res, 200, { ok: true, fired, rev });
    }

    return sendJson(res, 400, { ok: false, error: 'unknown op' });
  }

  sendJson(res, 404, { ok: false, error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock-rtdb-server listening on http://127.0.0.1:${PORT}`);
});
