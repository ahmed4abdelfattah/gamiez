import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  calculateAnswerPoints,
  normalizeTeamPoints,
  aggregateTeamStage,
  computeMatchStandings
} from '../src/engine/scoring.js';
import { generateMentalMathQuestion } from '../src/engine/mental_math_gen.js';
import {
  createMatchState,
  startStage,
  recordPlayerAnswer,
  finalizeStage,
  serializeState,
  hydrateState
} from '../src/engine/game_state.js';
import { validateDatabase, generateSeedSql } from '../scripts/seed_and_validate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DB = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'questions_db.json'), 'utf8'));

test('questions_db.json passes exhaustive validation (18 categories, 1080 Arabic questions, zero placeholder URLs)', () => {
  const res = validateDatabase(DB);
  assert.equal(res.valid, true, `Validation errors: ${res.errors.join('; ')}`);
  assert.equal(res.summary.categories, 18);
  assert.equal(res.summary.questions, 1080);

  const sql = generateSeedSql(DB);
  assert.ok(sql.includes('INSERT INTO categories'));
  assert.ok(sql.includes('INSERT INTO questions'));
  assert.ok(sql.includes('COMMIT;'));
});

test('Scoring engine computes base + speed + streak bonuses accurately', () => {
  assert.deepEqual(
    calculateAnswerPoints({ isCorrect: false, remainingSec: 12, totalSec: 15, nextStreak: 0 }),
    { base: 0, speed: 0, streak: 0, total: 0, milestone: null }
  );

  // Full time remaining + streak 1
  assert.deepEqual(
    calculateAnswerPoints({ isCorrect: true, remainingSec: 15, totalSec: 15, nextStreak: 1 }),
    { base: 100, speed: 50, streak: 0, total: 150, milestone: null }
  );

  // Half time remaining + streak 2 -> +20
  assert.deepEqual(
    calculateAnswerPoints({ isCorrect: true, remainingSec: 7.5, totalSec: 15, nextStreak: 2 }),
    { base: 100, speed: 25, streak: 20, total: 145, milestone: null }
  );

  // Streak 3 milestone -> +40, milestone: 3
  const s3 = calculateAnswerPoints({ isCorrect: true, remainingSec: 0, totalSec: 15, nextStreak: 3 });
  assert.equal(s3.streak, 40);
  assert.equal(s3.total, 140);
  assert.equal(s3.milestone, 3);

  // Streak 4+ -> +60; Streak 5 milestone
  const s5 = calculateAnswerPoints({ isCorrect: true, remainingSec: 15, totalSec: 15, nextStreak: 5 });
  assert.equal(s5.streak, 60);
  assert.equal(s5.total, 210);
  assert.equal(s5.milestone, 5);
});

test('Uneven Team Fairness Normalization, Perfect Stage +100, and Stage Winner +50', () => {
  assert.equal(normalizeTeamPoints(200, 2, 4, true), 400);
  assert.equal(normalizeTeamPoints(200, 2, 4, false), 200);

  const stage = aggregateTeamStage({
    stageNumber: 1,
    categorySlug: 'geography',
    categoryNameAr: 'جغرافيا العالم',
    teamAPlayers: [{ id: 'a1' }],
    teamBPlayers: [{ id: 'b1' }, { id: 'b2' }],
    teamARaw: 500,
    teamBRaw: 900,
    teamACorrect: 5,
    teamBCorrect: 4,
    teamAAnswered: 5,
    teamBAnswered: 5,
    questionsPerStage: 5,
    fairnessNormalization: true
  });

  // Team A gets +100 Perfect Stage -> 600 raw -> normalized x2 = 1200 > 900 -> +50 Stage Winner Bonus = 1250
  assert.equal(stage.fairnessApplied, true);
  assert.equal(stage.teamAPerfect, 100);
  assert.equal(stage.teamANormalized, 1200);
  assert.equal(stage.winnerSlot, 'A');
  assert.equal(stage.stageBonusA, 50);
  assert.equal(stage.teamAFinalStage, 1250);
  assert.equal(stage.teamBFinalStage, 900);
});

test('Game state serialization, Team MVP crowning, and tie detection work end-to-end', () => {
  const st = createMatchState({
    mode: 'team',
    stagesCount: 1,
    questionsPerStage: 2,
    timerSeconds: 15,
    fairnessNormalization: false
  });
  startStage(st, DB, 'capitals_flags');
  recordPlayerAnswer(st, { playerId: 'p_1', selectedIndex: 0, isCorrect: true, remainingSec: 10, totalSec: 15 });
  recordPlayerAnswer(st, { playerId: 'p_3', selectedIndex: 0, isCorrect: true, remainingSec: 10, totalSec: 15 });
  finalizeStage(st);

  const roundTrip = hydrateState(serializeState(st));
  const standings = computeMatchStandings(roundTrip);
  assert.equal(standings.isTie, true);
  assert.equal(standings.winnerSlot, 'tie');
  assert.ok(standings.teamA.mvp && standings.teamA.mvp.id === 'p_1');
  assert.ok(standings.teamB.mvp && standings.teamB.mvp.id === 'p_3');
});

test('Dynamic mental math generator produces exact arithmetic with 4 unique options', () => {
  for (const diff of ['easy', 'medium', 'hard']) {
    for (let i = 0; i < 20; i++) {
      const q = generateMentalMathQuestion(diff, i);
      const expected = Function(`"use strict"; return (${q.metadata.expression});`)();
      assert.equal(q.options_ar.length, 4);
      assert.equal(new Set(q.options_ar).size, 4);
      assert.equal(Number(q.options_ar[q.correct_index]), expected);
    }
  }
});
