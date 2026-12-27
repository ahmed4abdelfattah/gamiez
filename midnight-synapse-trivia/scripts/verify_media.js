#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DB_PATH = path.join(ROOT, 'data', 'questions_db.json');
const USER_AGENT = 'MidnightSynapseTrivia/1.0 (https://github.com/ahmed4abdelfattah/gamiez)';
const CONCURRENCY = 2;
const POLITE_DELAY_MS = 220;
const TIMEOUT_MS = 12000;
const MAX_RETRIES = 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function checkUrl(url) {
  const tryReq = async (method, extraHeaders = {}) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method,
        redirect: 'follow',
        signal: ctrl.signal,
        headers: { 'User-Agent': USER_AGENT, ...extraHeaders }
      });
      if (method === 'GET' && res.body) {
        try { await res.body.cancel(); } catch {}
      }
      return {
        ok: res.ok,
        status: res.status,
        contentType: res.headers.get('content-type') || '',
        retryAfter: res.headers.get('retry-after') || ''
      };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let r = { ok: false, status: 0, contentType: '', retryAfter: '' };
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      r = await tryReq('HEAD');
      if (!r.ok && (r.status === 405 || r.status === 403 || r.status === 400)) {
        r = await tryReq('GET', { Range: 'bytes=0-1024' });
      }
      if (!r.ok && (r.status === 429 || r.status === 503) && attempt < MAX_RETRIES) {
        const raSec = Number(r.retryAfter);
        const delayMs = Number.isFinite(raSec) && raSec > 0 ? raSec * 1000 : 1000 * (2 ** attempt);
        await sleep(delayMs);
        continue;
      }
      break;
    }
    if (url.includes('wikimedia.org')) {
      await sleep(POLITE_DELAY_MS);
    }
    return { url, ok: r.ok, status: r.status, contentType: r.contentType };
  } catch (err) {
    if (url.includes('wikimedia.org')) {
      await sleep(POLITE_DELAY_MS);
    }
    return { url, ok: false, status: 0, contentType: '', error: err.message };
  }
}

async function runPool(items, worker, limit) {
  const results = new Array(items.length);
  let idx = 0;
  async function next() {
    while (idx < items.length) {
      const cur = idx++;
      results[cur] = await worker(items[cur]);
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

async function main() {
  const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  const urlRefs = new Map();

  for (const q of db.questions) {
    if (q.media_url) {
      if (!urlRefs.has(q.media_url)) urlRefs.set(q.media_url, []);
      urlRefs.get(q.media_url).push({ id: q.id, category: q.category_slug, field: 'media_url' });
    }
    if (q.audio_url) {
      if (!urlRefs.has(q.audio_url)) urlRefs.set(q.audio_url, []);
      urlRefs.get(q.audio_url).push({ id: q.id, category: q.category_slug, field: 'audio_url' });
    }
  }

  const urls = Array.from(urlRefs.keys());
  console.log(`Checking ${urls.length} unique media URL(s) across ${db.questions.length} questions...`);

  const checks = await runPool(urls, checkUrl, CONCURRENCY);
  const broken = [];
  const byCategory = {};

  for (const res of checks) {
    const refs = urlRefs.get(res.url);
    for (const ref of refs) {
      if (!byCategory[ref.category]) byCategory[ref.category] = { ok: 0, fail: 0 };
      if (res.ok) byCategory[ref.category].ok++;
      else byCategory[ref.category].fail++;
    }
    if (!res.ok) broken.push({ ...res, refs });
  }

  for (const [cat, stat] of Object.entries(byCategory)) {
    console.log(`  - ${cat}: ${stat.ok} OK, ${stat.fail} FAIL`);
  }

  if (broken.length > 0) {
    console.error(`\nBROKEN MEDIA URLS (${broken.length}):`);
    for (const b of broken) {
      const ids = b.refs.map((r) => `${r.id}.${r.field}`).join(', ');
      console.error(`  [${b.status}] ${b.url} (${ids}) ${b.error || ''}`);
    }
    process.exit(1);
  }

  console.log(`\nALL ${urls.length} UNIQUE MEDIA URLS RETURNED HTTP 2xx!`);
}

main();
