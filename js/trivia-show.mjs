// Pure presentation helpers for the «تعفن دماغي» quiz-show redesign.
// Server state stays authoritative: these only rank/format what it sent.

// Ranked final entries. Solo: one entry per player (score = player score).
// Teams: one entry per team (score = server team average in v.scores).
// Ties share a rank (dense ranking) and are co-winners.
export function finalStandings(v) {
  const entries = v.groups
    ? (v.scores || []).map((score, team) => ({
        key: 't' + team, team, score,
        members: v.players.map((p, i) => ({ ...p, i })).filter(p => p.team === team),
        winner: (v.winners || []).includes(team),
      }))
    : v.players.map((p, i) => ({
        key: 'p' + i, team: p.team, score: p.score, streak: p.streak || 0,
        members: [{ ...p, i }], winner: (v.winners || []).includes(p.team),
      }))
  entries.sort((a, b) => b.score - a.score)
  let rank = 0, prev = null
  for (const e of entries) {
    if (e.score !== prev) { rank++; prev = e.score }
    e.rank = rank
  }
  return entries
}

// Podium order for display: 2nd, 1st, 3rd (missing places omitted).
export function podiumOrder(entries) {
  const top = entries.filter(e => e.rank <= 3)
  return [top.find(e => e.rank === 2), top.find(e => e.rank === 1), top.find(e => e.rank === 3)]
    .filter(Boolean)
}

// Timer-ring fraction remaining, clamped to [0,1].
export function ringFraction(remainingMs, totalMs) {
  if (!totalMs || totalMs <= 0) return 0
  return Math.min(1, Math.max(0, remainingMs / totalMs))
}

// Points I gained on the reveal, from server score deltas (null if unknown).
export function gainedPoints(before, after) {
  if (!before || !after || before.me !== after.me) return null
  const a = before.players?.[before.me]?.score, b = after.players?.[after.me]?.score
  return Number.isFinite(a) && Number.isFinite(b) ? b - a : null
}
