/**
 * Midnight Synapse — Room-Ready Game State Machine
 * Supports Solo / FFA (1–8 players) and 2-Team Battle (Team A vs Team B)
 * with alternating or simultaneous turns, fairness normalization, stage history,
 * Sudden-Death Tie-Breaker, and full JSON serialization.
 */

import { calculateAnswerPoints, aggregateTeamStage, computeMatchStandings } from './scoring.js';
import { generateMentalMathQuestion } from './mental_math_gen.js';

function shuffle(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function createRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

export function createMatchState({
  mode = 'team',
  turnMode = 'alternating',
  stagesCount = 2,
  questionsPerStage = 5,
  timerSeconds = 15,
  fairnessNormalization = true,
  difficulty = 'medium',
  teams = null,
  players = null
} = {}) {
  const cleanMode = mode === 'solo' ? 'solo' : 'team';
  const defaultTeams = {
    A: {
      slot: 'A',
      name: (teams && teams.A && teams.A.name) || 'فريق النجوم',
      color: (teams && teams.A && teams.A.color) || '#38BDF8',
      stageScore: 0,
      cumulativeScore: 0,
      stageBonusTotal: 0,
      stageWins: 0
    },
    B: {
      slot: 'B',
      name: (teams && teams.B && teams.B.name) || 'فريق الصاعقة',
      color: (teams && teams.B && teams.B.color) || '#FB7185',
      stageScore: 0,
      cumulativeScore: 0,
      stageBonusTotal: 0,
      stageWins: 0
    }
  };

  const rawPlayers = Array.isArray(players) && players.length
    ? players
    : cleanMode === 'team'
      ? [
          { name: 'أحمد', avatar: '⚡', teamSlot: 'A' },
          { name: 'سارة', avatar: '🚀', teamSlot: 'A' },
          { name: 'عمر', avatar: '🔥', teamSlot: 'B' },
          { name: 'ندى', avatar: '💎', teamSlot: 'B' }
        ]
      : [
          { name: 'أحمد', avatar: '🧠' },
          { name: 'سارة', avatar: '⚡' }
        ];

  const normalizedPlayers = rawPlayers.map((p, idx) => ({
    id: p.id || `p_${idx + 1}`,
    name: String(p.name || `لاعب ${idx + 1}`).trim().slice(0, 20),
    avatar: p.avatar || ['🧠', '⚡', '🚀', '🔥', '💎', '🎯', '🌟', '👑'][idx % 8],
    teamSlot: cleanMode === 'team' ? (p.teamSlot === 'B' ? 'B' : 'A') : null,
    totalPoints: 0,
    stagePoints: 0,
    correctCount: 0,
    stageCorrectCount: 0,
    stageAnsweredCount: 0,
    answeredCount: 0,
    totalResponseMs: 0,
    currentStreak: 0,
    bestStreak: 0
  }));

  return {
    roomCode: createRoomCode(),
    screen: 'home', // home | setup | wheel | stage_intro | play | stage_recap | tie_breaker | podium
    mode: cleanMode,
    turnMode: turnMode === 'simultaneous' ? 'simultaneous' : 'alternating',
    stagesCount: Math.max(1, Math.min(6, Number(stagesCount) || 2)),
    questionsPerStage: Math.max(1, Math.min(60, Number(questionsPerStage) || 5)),
    timerSeconds: Math.max(10, Math.min(30, Number(timerSeconds) || 15)),
    fairnessNormalization: Boolean(fairnessNormalization),
    difficulty: ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'medium',
    teams: defaultTeams,
    players: normalizedPlayers,
    currentStageNumber: 0,
    selectedCategory: null,
    usedCategories: [],
    usedQuestionIds: [],
    stageQuestions: [],
    questionIndex: 0,
    activePlayerTurnIndex: 0,
    simultaneousQueueIdx: 0,
    simultaneousResponses: [], // collected responses per question in simultaneous mode
    stageHistory: [],
    lastStageSummary: null,
    tieBreakerQuestion: null,
    tieBreakerStep: 0, // 0 = A/P1, 1 = B/P2
    tieBreakerResults: [],
    tieBreakerWinner: null
  };
}

export function buildStageQuestions(state, db, categorySlug, countOverride = null) {
  const count = countOverride || state.questionsPerStage;
  const pool = db.questions.filter(
    (q) => q.category_slug === categorySlug && !state.usedQuestionIds.includes(q.id)
  );
  // Spread alternate formulations of the same fact across long rounds.
  const facts = new Set(), primary = [], extra = [];
  for (const q of shuffle(pool)) {
    const key = q.explanation_ar || q.id;
    (facts.has(key) ? extra : primary).push(q);
    facts.add(key);
  }
  // Ahmed's rule: 30% of served questions are hard (3 of 10), rest existing.
  const hardCount = Math.round(count * 0.3);
  const ordered = primary.concat(extra);
  const hard = ordered.filter((q) => q.difficulty === 'hard').slice(0, hardCount);
  const rest = ordered.filter((q) => q.difficulty !== 'hard').slice(0, count - hard.length);
  const selected = shuffle(hard.concat(rest));
  if (selected.length < count) {
    for (const q of ordered) {
      if (selected.length >= count) break;
      if (!selected.some((s) => s.id === q.id)) selected.push(q);
    }
  }

  // Dynamic mental math refill if pool runs low
  if (categorySlug === 'mental_math' && selected.length < count) {
    let seq = 1;
    while (selected.length < count) {
      selected.push(generateMentalMathQuestion(state.difficulty, seq++));
    }
  } else if (selected.length < count) {
    const fallback = shuffle(db.questions.filter((q) => q.category_slug === categorySlug));
    for (const q of fallback) {
      if (selected.length >= count) break;
      if (!selected.some((s) => s.id === q.id)) selected.push(q);
    }
  }
  return selected;
}

export function startStage(state, db, categorySlug) {
  const cat = db.categories.find((c) => c.slug === categorySlug);
  if (!cat) throw new Error(`Unknown category: ${categorySlug}`);

  state.currentStageNumber += 1;
  state.selectedCategory = cat;
  if (!state.usedCategories.includes(categorySlug)) state.usedCategories.push(categorySlug);
  state.stageQuestions = buildStageQuestions(state, db, categorySlug);
  state.stageQuestions.forEach((q) => {
    if (!q.metadata?.generated) state.usedQuestionIds.push(q.id);
  });

  state.questionIndex = 0;
  state.simultaneousQueueIdx = 0;
  state.simultaneousResponses = [];
  state.teams.A.stageScore = 0;
  state.teams.B.stageScore = 0;

  for (const p of state.players) {
    p.stagePoints = 0;
    p.stageCorrectCount = 0;
    p.stageAnsweredCount = 0;
  }

  state.screen = 'stage_intro';
  return state.stageQuestions;
}

export function getActivePlayer(state) {
  if (state.turnMode === 'simultaneous' && state.screen === 'play') {
    return state.players[state.simultaneousQueueIdx] || state.players[0];
  }
  if (state.screen === 'tie_breaker') {
    if (state.mode === 'team') {
      const targetSlot = state.tieBreakerStep === 0 ? 'A' : 'B';
      return state.players.find((p) => p.teamSlot === targetSlot) || state.players[0];
    }
    const standings = computeMatchStandings(state);
    return standings.ranking[state.tieBreakerStep] || state.players[0];
  }
  return state.players[state.activePlayerTurnIndex % state.players.length];
}

export function recordPlayerAnswer(state, { playerId, selectedIndex, isCorrect, remainingSec, totalSec }) {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) throw new Error(`Player not found: ${playerId}`);

  const responseMs = Math.round(Math.max(0, totalSec - remainingSec) * 1000);
  const nextStreak = isCorrect ? player.currentStreak + 1 : 0;
  const pts = calculateAnswerPoints({ isCorrect, remainingSec, totalSec, nextStreak });

  player.answeredCount += 1;
  player.stageAnsweredCount += 1;
  player.totalResponseMs += responseMs;
  player.currentStreak = nextStreak;
  if (nextStreak > player.bestStreak) player.bestStreak = nextStreak;

  if (isCorrect) {
    player.correctCount += 1;
    player.stageCorrectCount += 1;
    player.totalPoints += pts.total;
    player.stagePoints += pts.total;
  }

  if (state.mode === 'team' && player.teamSlot) {
    state.teams[player.teamSlot].stageScore += pts.total;
    state.teams[player.teamSlot].cumulativeScore += pts.total;
  }

  return {
    player,
    selectedIndex,
    isCorrect,
    responseMs,
    nextStreak,
    ...pts
  };
}

export function finalizeStage(state) {
  if (state.mode === 'team') {
    const teamAPlayers = state.players.filter((p) => p.teamSlot === 'A');
    const teamBPlayers = state.players.filter((p) => p.teamSlot === 'B');
    const sum = (list, key) => list.reduce((s, p) => s + (p[key] || 0), 0);

    const summary = aggregateTeamStage({
      stageNumber: state.currentStageNumber,
      categorySlug: state.selectedCategory.slug,
      categoryNameAr: state.selectedCategory.name_ar,
      teamAPlayers,
      teamBPlayers,
      teamARaw: sum(teamAPlayers, 'stagePoints'),
      teamBRaw: sum(teamBPlayers, 'stagePoints'),
      teamACorrect: sum(teamAPlayers, 'stageCorrectCount'),
      teamBCorrect: sum(teamBPlayers, 'stageCorrectCount'),
      teamAAnswered: sum(teamAPlayers, 'stageAnsweredCount'),
      teamBAnswered: sum(teamBPlayers, 'stageAnsweredCount'),
      questionsPerStage: state.questionsPerStage,
      fairnessNormalization: state.fairnessNormalization
    });

    // Replace raw stage addition with normalized + perfect + stage winner bonus delta
    const rawOnlyA = sum(teamAPlayers, 'stagePoints');
    const rawOnlyB = sum(teamBPlayers, 'stagePoints');
    state.teams.A.cumulativeScore += summary.teamAFinalStage - rawOnlyA;
    state.teams.B.cumulativeScore += summary.teamBFinalStage - rawOnlyB;
    state.teams.A.stageScore = summary.teamAFinalStage;
    state.teams.B.stageScore = summary.teamBFinalStage;
    state.teams.A.stageBonusTotal += summary.stageBonusA + summary.teamAPerfect;
    state.teams.B.stageBonusTotal += summary.stageBonusB + summary.teamBPerfect;
    if (summary.winnerSlot === 'A') state.teams.A.stageWins += 1;
    if (summary.winnerSlot === 'B') state.teams.B.stageWins += 1;

    state.lastStageSummary = summary;
    state.stageHistory.push(summary);
    state.screen = 'stage_recap';
    return summary;
  }

  // Solo mode: award +100 Perfect Stage Bonus for any player answering all their questions correctly (when stage complete)
  const perfectPlayers = [];
  for (const p of state.players) {
    if (p.stageAnsweredCount > 0 && p.stageCorrectCount === p.stageAnsweredCount && p.stageAnsweredCount >= Math.min(state.questionsPerStage, Math.ceil(state.questionsPerStage / state.players.length))) {
      // Award full 100pts bonus strictly for 5/5 in single-player or everyone matching full stage streak
      if (p.stageCorrectCount >= state.questionsPerStage) {
        p.totalPoints += 100;
        p.stagePoints += 100;
        perfectPlayers.push(p.name);
      }
    }
  }
  const summary = {
    stageNumber: state.currentStageNumber,
    categorySlug: state.selectedCategory.slug,
    categoryNameAr: state.selectedCategory.name_ar,
    perfectPlayers,
    standings: computeMatchStandings(state).ranking
  };
  state.lastStageSummary = summary;
  state.stageHistory.push(summary);
  state.screen = 'stage_recap';
  return summary;
}

export function serializeState(state) {
  return JSON.stringify(state);
}

export function hydrateState(raw) {
  return typeof raw === 'string' ? JSON.parse(raw) : JSON.parse(JSON.stringify(raw));
}
