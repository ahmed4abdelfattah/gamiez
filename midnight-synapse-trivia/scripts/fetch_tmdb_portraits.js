#!/usr/bin/env node
/**
 * Optional TMDB Portrait Upgrade Helper for Egyptian Movie & Series Characters.
 * Usage:
 *   TMDB_API_KEY=your_key node scripts/fetch_tmdb_portraits.js [--apply]
 *
 * Without --apply, prints candidate https://image.tmdb.org/t/p/w500/... URLs
 * without mutating data/questions_db.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DB_PATH = path.join(ROOT, 'data', 'questions_db.json');

const API_KEY = process.env.TMDB_API_KEY || '';
const APPLY = process.argv.includes('--apply');
const TARGET_CATS = new Set(['egypt_movie_chars', 'egypt_series_chars']);

async function searchTmdbPerson(actorName) {
  const url = `https://api.themoviedb.org/3/search/person?api_key=${encodeURIComponent(API_KEY)}&language=ar-EG&query=${encodeURIComponent(actorName)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`TMDB HTTP ${res.status}`);
  const data = await res.json();
  const top = (data.results || []).find((r) => r.profile_path);
  return top ? `https://image.tmdb.org/t/p/w500${top.profile_path}` : null;
}

async function main() {
  if (!API_KEY) {
    console.log('TMDB_API_KEY is not set. Keeping verified Wikimedia Commons URLs in data/questions_db.json.');
    console.log('To upgrade portraits from TMDB, run:');
    console.log('  TMDB_API_KEY=YOUR_KEY node scripts/fetch_tmdb_portraits.js --apply');
    return;
  }

  const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  let updated = 0;

  for (const q of db.questions) {
    if (!TARGET_CATS.has(q.category_slug)) continue;
    const actor = q.metadata && q.metadata.actor_ar;
    if (!actor) continue;
    try {
      const tmdbUrl = await searchTmdbPerson(actor);
      if (tmdbUrl) {
        console.log(`${q.id} (${actor}) -> ${tmdbUrl}`);
        if (APPLY) {
          q.media_url = tmdbUrl;
          updated++;
        }
      } else {
        console.log(`${q.id} (${actor}) -> no TMDB portrait found (kept existing URL)`);
      }
    } catch (err) {
      console.warn(`${q.id} (${actor}) lookup failed: ${err.message}`);
    }
  }

  if (APPLY && updated > 0) {
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2) + '\n', 'utf8');
    console.log(`Updated ${updated} portrait URL(s) in data/questions_db.json.`);
  }
}

main();
