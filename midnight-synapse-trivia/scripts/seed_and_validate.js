#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DB_PATH = path.join(ROOT, 'data', 'questions_db.json');
const SEED_SQL_PATH = path.join(ROOT, 'data', 'seed.sql');

const REQUIRED_CATEGORIES = [
  'movies_series',
  'physics_math',
  'football',
  'geography',
  'islamic',
  'egyptian_history',
  'en_to_ar',
  'mental_math',
  'capitals_flags',
  'world_photos',
  'global_brands',
  'egypt_movie_chars',
  'egypt_series_chars',
  'audio_phrases',
  'world_food',
  'egypt_proverbs',
  'tech_inventions',
  'arabic_audio_quotes'
];

const PLACEHOLDER_RE = /(example\.com|placeholder\.|via\.placeholder|dummyimage|loremflickr)/i;
const BCP47_RE = /^[a-z]{2,3}(-[A-Z]{2})?$/;

function sqlStr(val) {
  if (val === null || val === undefined) return 'NULL';
  return "'" + String(val).replace(/'/g, "''") + "'";
}

function sqlJson(val) {
  return sqlStr(JSON.stringify(val ?? {})) + '::jsonb';
}

function evaluateMentalExpression(expr) {
  if (typeof expr !== 'string' || !/^[0-9+\-*/().\s]+$/.test(expr)) return null;
  try {
    const val = Function(`"use strict"; return (${expr});`)();
    return Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

export function validateDatabase(db) {
  const errors = [];
  if (!db || typeof db !== 'object') {
    return { valid: false, errors: ['Database root must be an object'], summary: {} };
  }
  const categories = Array.isArray(db.categories) ? db.categories : [];
  const questions = Array.isArray(db.questions) ? db.questions : [];
  const catMap = new Map();

  for (const c of categories) {
    if (!c.slug || catMap.has(c.slug)) {
      errors.push(`Duplicate or missing category slug: ${c.slug}`);
      continue;
    }
    if (!c.name_ar || !c.name_en || !c.group_type || !c.card_type) {
      errors.push(`Category ${c.slug} missing required fields`);
    }
    catMap.set(c.slug, c);
  }

  for (const reqSlug of REQUIRED_CATEGORIES) {
    if (!catMap.has(reqSlug)) errors.push(`Missing required category: ${reqSlug}`);
  }

  const seenQIds = new Set();
  const counts = {};
  for (const slug of catMap.keys()) counts[slug] = 0;

  for (const q of questions) {
    if (!q.id || seenQIds.has(q.id)) {
      errors.push(`Duplicate or missing question id: ${q.id}`);
      continue;
    }
    seenQIds.add(q.id);

    if (!catMap.has(q.category_slug)) {
      errors.push(`Question ${q.id} references unknown category ${q.category_slug}`);
      continue;
    }
    counts[q.category_slug] = (counts[q.category_slug] || 0) + 1;

    if (!q.question_ar || String(q.question_ar).trim().length < 4) {
      errors.push(`Question ${q.id} has empty/short question_ar`);
    }
    if (!q.explanation_ar || String(q.explanation_ar).trim().length < 4) {
      errors.push(`Question ${q.id} has empty/short explanation_ar`);
    }
    if (!Array.isArray(q.options_ar) || q.options_ar.length !== 4) {
      errors.push(`Question ${q.id} must have exactly 4 options_ar`);
    } else {
      const normalized = q.options_ar.map((o) => String(o ?? '').trim());
      if (normalized.some((o) => !o)) {
        errors.push(`Question ${q.id} contains an empty option`);
      }
      if (new Set(normalized).size !== 4) {
        errors.push(`Question ${q.id} contains duplicate options: ${JSON.stringify(normalized)}`);
      }
    }
    if (!Number.isInteger(q.correct_index) || q.correct_index < 0 || q.correct_index > 3) {
      errors.push(`Question ${q.id} has invalid correct_index: ${q.correct_index}`);
    }

    if (q.media_url) {
      if (!/^https:\/\/.+/.test(q.media_url) || PLACEHOLDER_RE.test(q.media_url)) {
        errors.push(`Question ${q.id} has invalid or placeholder media_url: ${q.media_url}`);
      }
    }
    if (['flag', 'photo', 'brand', 'character'].includes(q.card_type) && !q.media_url) {
      errors.push(`Visual question ${q.id} (${q.card_type}) is missing media_url`);
    }
    if (q.card_type === 'flag' && q.media_url && !q.media_url.startsWith('https://flagcdn.com/w320/')) {
      errors.push(`Flag question ${q.id} should use flagcdn.com/w320/{iso2}.png`);
    }
    if (q.card_type === 'brand' && q.media_url && !q.media_url.startsWith('https://cdn.simpleicons.org/') && !q.media_url.includes('wikimedia.org')) {
      errors.push(`Brand question ${q.id} should use Simple Icons CDN or Wikimedia Commons`);
    }

    if (q.audio_url) {
      if (!/^https:\/\/.+/.test(q.audio_url) || PLACEHOLDER_RE.test(q.audio_url)) {
        errors.push(`Question ${q.id} has invalid or placeholder audio_url: ${q.audio_url}`);
      }
    }
    if (q.card_type === 'audio') {
      if (!q.spoken_text || !q.lang_code || !BCP47_RE.test(q.lang_code)) {
        errors.push(`Audio question ${q.id} requires valid spoken_text and BCP-47 lang_code`);
      }
    }

    if (q.category_slug === 'mental_math' && q.metadata && q.metadata.expression) {
      const expected = evaluateMentalExpression(q.metadata.expression);
      const actualStr = String(q.options_ar[q.correct_index] ?? '').trim();
      const actualNum = Number(actualStr);
      if (expected === null || !Number.isFinite(actualNum) || Math.abs(actualNum - expected) > 1e-6) {
        errors.push(`Mental math ${q.id} mismatch: expr "${q.metadata.expression}" = ${expected}, got "${actualStr}"`);
      }
    }
  }

  for (const reqSlug of REQUIRED_CATEGORIES) {
    if ((counts[reqSlug] || 0) !== 80) {
      errors.push(`Category ${reqSlug} has only ${counts[reqSlug] || 0} questions (exactly 80 required)`);
    }
    const hard = questions.filter((q) => q.category_slug === reqSlug && q.difficulty === 'hard').length;
    if (hard < 20) errors.push(`Category ${reqSlug} has only ${hard} hard questions (at least 20 required)`);
  }

  if (questions.length !== 1440) {
    errors.push(`Total questions ${questions.length} must be 1440`);
  }

  return {
    valid: errors.length === 0,
    errors,
    summary: {
      categories: categories.length,
      questions: questions.length,
      counts
    }
  };
}

export function generateSeedSql(db) {
  const lines = [
    '-- Generated by scripts/seed_and_validate.js — Do not edit by hand',
    'BEGIN;',
    ''
  ];

  for (const c of db.categories) {
    lines.push(
      `INSERT INTO categories (slug, name_ar, name_en, description_ar, group_type, card_type, icon_key, accent_color, is_bonus, display_order)` +
        ` VALUES (${sqlStr(c.slug)}, ${sqlStr(c.name_ar)}, ${sqlStr(c.name_en)}, ${sqlStr(c.description_ar || '')}, ${sqlStr(c.group_type)}, ${sqlStr(c.card_type)}, ${sqlStr(c.icon_key || 'spark')}, ${sqlStr(c.accent_color || '#38BDF8')}, ${c.is_bonus ? 'TRUE' : 'FALSE'}, ${Number(c.display_order || 0)})` +
        ` ON CONFLICT (slug) DO UPDATE SET name_ar = EXCLUDED.name_ar, name_en = EXCLUDED.name_en, description_ar = EXCLUDED.description_ar, group_type = EXCLUDED.group_type, card_type = EXCLUDED.card_type, icon_key = EXCLUDED.icon_key, accent_color = EXCLUDED.accent_color, is_bonus = EXCLUDED.is_bonus, display_order = EXCLUDED.display_order;`
    );
  }

  lines.push('');

  for (const q of db.questions) {
    lines.push(
      `INSERT INTO questions (id, category_slug, card_type, difficulty, question_ar, options_ar, correct_index, explanation_ar, hint_ar, media_url, media_fallback_label, audio_url, spoken_text, lang_code, lang_label_ar, metadata)` +
        ` VALUES (${sqlStr(q.id)}, ${sqlStr(q.category_slug)}, ${sqlStr(q.card_type)}, ${sqlStr(q.difficulty || 'medium')}, ${sqlStr(q.question_ar)}, ${sqlJson(q.options_ar)}, ${Number(q.correct_index)}, ${sqlStr(q.explanation_ar)}, ${sqlStr(q.hint_ar || null)}, ${sqlStr(q.media_url || null)}, ${sqlStr(q.media_fallback_label || null)}, ${sqlStr(q.audio_url || null)}, ${sqlStr(q.spoken_text || null)}, ${sqlStr(q.lang_code || null)}, ${sqlStr(q.lang_label_ar || null)}, ${sqlJson(q.metadata || {})})` +
        ` ON CONFLICT (id) DO UPDATE SET category_slug = EXCLUDED.category_slug, card_type = EXCLUDED.card_type, difficulty = EXCLUDED.difficulty, question_ar = EXCLUDED.question_ar, options_ar = EXCLUDED.options_ar, correct_index = EXCLUDED.correct_index, explanation_ar = EXCLUDED.explanation_ar, hint_ar = EXCLUDED.hint_ar, media_url = EXCLUDED.media_url, media_fallback_label = EXCLUDED.media_fallback_label, audio_url = EXCLUDED.audio_url, spoken_text = EXCLUDED.spoken_text, lang_code = EXCLUDED.lang_code, lang_label_ar = EXCLUDED.lang_label_ar, metadata = EXCLUDED.metadata;`
    );
  }

  lines.push('', 'COMMIT;', '');
  return lines.join('\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const writeSql = process.argv.includes('--write-sql');
  const raw = fs.readFileSync(DB_PATH, 'utf8');
  const db = JSON.parse(raw);
  const result = validateDatabase(db);

  if (!result.valid) {
    console.error(`VALIDATION FAILED (${result.errors.length} error(s)):`);
    for (const err of result.errors) console.error('  -', err);
    process.exit(1);
  }

  console.log(`DATABASE VALID: ${result.summary.categories} categories, ${result.summary.questions} questions`);
  for (const [slug, n] of Object.entries(result.summary.counts)) {
    console.log(`  - ${slug}: ${n}`);
  }

  if (writeSql) {
    const sql = generateSeedSql(db);
    fs.writeFileSync(SEED_SQL_PATH, sql, 'utf8');
    console.log(`SQL seed written to ${path.relative(ROOT, SEED_SQL_PATH)} (${sql.split('\n').length} lines)`);
  }
}
