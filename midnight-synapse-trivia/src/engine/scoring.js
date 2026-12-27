/**
 * Midnight Synapse — Solo & Team Scoring Engine
 * Exact rules:
 *  - Base points: +100 per correct answer (0 for wrong / timeout)
 *  - Speed bonus: up to +50 scaled linearly by remaining seconds / total seconds
 *  - Streak bonuses: 2x -> +20, 3x -> +40, 4x+ -> +60
 *  - Perfect Stage Bonus: +100 when answering 5/5 correctly in a stage
 *  - Stage Winner Bonus (Team Mode): +50 to the team winning a 5-question stage
 *  - Uneven Team Fairness Toggle: normalize raw score = Math.round((raw / teamSize) * maxTeamSize)
 */

export const SCORING_RULES = Object.freeze({
  BASE_CORRECT: 100,
  MAX_SPEED_BONUS: 50,
  STREAK_BONUSES: Object.freeze({
    2: 20,
    3: 40,
    4: 60
  }),
  STREAK_MILESTONES: Object.freeze([3, 5, 10]),
  PERFECT_STAGE_BONUS: 100,
  STAGE_WINNER_BONUS: 50
});

export function getStreakBonus(nextStreak) {
  if (nextStreak >= 4) return SCORING_RULES.STREAK_BONUSES[4];
  if (nextStreak === 3) return SCORING_RULES.STREAK_BONUSES[3];
  if (nextStreak === 2) return SCORING_RULES.STREAK_BONUSES[2];
  return 0;
}

export function calculateAnswerPoints({ isCorrect, remainingSec, totalSec, nextStreak }) {
  if (!isCorrect) {
    return { base: 0, speed: 0, streak: 0, total: 0, milestone: null };
  }
  const safeTotal = Math.max(1, Number(totalSec) || 15);
  const ratio = Math.max(0, Math.min(1, Number(remainingSec) / safeTotal));
  const base = SCORING_RULES.BASE_CORRECT;
  const speed = Math.round(SCORING_RULES.MAX_SPEED_BONUS * ratio);
  const streak = getStreakBonus(Number(nextStreak) || 0);
  const milestone = SCORING_RULES.STREAK_MILESTONES.includes(nextStreak) ? nextStreak : null;
  return {
    base,
    speed,
    streak,
    total: base + speed + streak,
    milestone
  };
}

export function normalizeTeamPoints(rawPoints, teamCount, maxTeamCount, fairnessEnabled) {
  if (!fairnessEnabled || !teamCount || !maxTeamCount || teamCount === maxTeamCount) {
    return Math.round(rawPoints);
  }
  return Math.round((rawPoints / teamCount) * maxTeamCount);
}

/**
 * Aggregates a completed 5-question stage between Team A and Team B.
 */
export function aggregateTeamStage({
  stageNumber,
  categorySlug,
  categoryNameAr,
  teamAPlayers,
  teamBPlayers,
  teamARaw,
  teamBRaw,
  teamACorrect,
  teamBCorrect,
  teamAAnswered,
  teamBAnswered,
  questionsPerStage = 5,
  fairnessNormalization = true
}) {
  const countA = teamAPlayers.length || 1;
  const countB = teamBPlayers.length || 1;
  const maxCount = Math.max(countA, countB);
  const isUneven = countA !== countB;

  const teamAPerfect =
    teamAAnswered >= questionsPerStage && teamACorrect === teamAAnswered ? SCORING_RULES.PERFECT_STAGE_BONUS : 0;
  const teamBPerfect =
    teamBAnswered >= questionsPerStage && teamBCorrect === teamBAnswered ? SCORING_RULES.PERFECT_STAGE_BONUS : 0;

  const teamARawWithPerfect = teamARaw + teamAPerfect;
  const teamBRawWithPerfect = teamBRaw + teamBPerfect;

  const teamANormalized = normalizeTeamPoints(teamARawWithPerfect, countA, maxCount, fairnessNormalization && isUneven);
  const teamBNormalized = normalizeTeamPoints(teamBRawWithPerfect, countB, maxCount, fairnessNormalization && isUneven);

  let winnerSlot = 'tie';
  let bonusA = 0;
  let bonusB = 0;
  if (teamANormalized > teamBNormalized) {
    winnerSlot = 'A';
    bonusA = SCORING_RULES.STAGE_WINNER_BONUS;
  } else if (teamBNormalized > teamANormalized) {
    winnerSlot = 'B';
    bonusB = SCORING_RULES.STAGE_WINNER_BONUS;
  }

  return {
    stageNumber,
    categorySlug,
    categoryNameAr,
    isUneven,
    fairnessApplied: Boolean(fairnessNormalization && isUneven),
    countA,
    countB,
    teamARaw: teamARawWithPerfect,
    teamBRaw: teamBRawWithPerfect,
    teamANormalized,
    teamBNormalized,
    teamAPerfect,
    teamBPerfect,
    winnerSlot,
    stageBonusA: bonusA,
    stageBonusB: bonusB,
    teamAFinalStage: teamANormalized + bonusA,
    teamBFinalStage: teamBNormalized + bonusB
  };
}

function comparePlayersForMvp(a, b) {
  if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
  if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
  const avgA = a.answeredCount > 0 ? a.totalResponseMs / a.answeredCount : Number.MAX_SAFE_INTEGER;
  const avgB = b.answeredCount > 0 ? b.totalResponseMs / b.answeredCount : Number.MAX_SAFE_INTEGER;
  return avgA - avgB;
}

export function playerMetrics(p) {
  const accuracyPct = p.answeredCount > 0 ? Math.round((p.correctCount / p.answeredCount) * 100) : 0;
  const avgResponseSec = p.answeredCount > 0 ? Number((p.totalResponseMs / p.answeredCount / 1000).toFixed(2)) : 0;
  return {
    ...p,
    accuracyPct,
    avgResponseSec
  };
}

export function computeMatchStandings(state) {
  const enrichedPlayers = state.players.map(playerMetrics).sort(comparePlayersForMvp);
  const matchMvp = enrichedPlayers[0] || null;

  if (state.mode === 'solo') {
    const top = enrichedPlayers[0] || null;
    const second = enrichedPlayers[1] || null;
    const isExactTie = Boolean(top && second && top.totalPoints === second.totalPoints);
    const fastestWinner = isExactTie
      ? (top.avgResponseSec <= second.avgResponseSec ? top : second)
      : top;
    return {
      mode: 'solo',
      ranking: enrichedPlayers,
      isTie: isExactTie,
      winnerPlayer: top,
      fastestTieBreakerPlayer: fastestWinner,
      matchMvp
    };
  }

  const teamAPlayers = enrichedPlayers.filter((p) => p.teamSlot === 'A');
  const teamBPlayers = enrichedPlayers.filter((p) => p.teamSlot === 'B');
  const avgMs = (list) => {
    const totAns = list.reduce((s, p) => s + p.answeredCount, 0);
    const totMs = list.reduce((s, p) => s + p.totalResponseMs, 0);
    return totAns > 0 ? totMs / totAns : Number.MAX_SAFE_INTEGER;
  };

  const scoreA = state.teams.A.cumulativeScore;
  const scoreB = state.teams.B.cumulativeScore;
  const isTie = scoreA === scoreB;
  const avgMsA = avgMs(teamAPlayers);
  const avgMsB = avgMs(teamBPlayers);

  let winnerSlot = 'tie';
  if (scoreA > scoreB) winnerSlot = 'A';
  else if (scoreB > scoreA) winnerSlot = 'B';

  const fastestTeamSlot = avgMsA <= avgMsB ? 'A' : 'B';

  return {
    mode: 'team',
    teamA: {
      ...state.teams.A,
      players: teamAPlayers,
      mvp: teamAPlayers[0] || null,
      avgResponseSec: avgMsA < Number.MAX_SAFE_INTEGER ? Number((avgMsA / 1000).toFixed(2)) : 0
    },
    teamB: {
      ...state.teams.B,
      players: teamBPlayers,
      mvp: teamBPlayers[0] || null,
      avgResponseSec: avgMsB < Number.MAX_SAFE_INTEGER ? Number((avgMsB / 1000).toFixed(2)) : 0
    },
    isTie,
    winnerSlot,
    fastestTeamSlot,
    ranking: enrichedPlayers,
    matchMvp
  };
}
