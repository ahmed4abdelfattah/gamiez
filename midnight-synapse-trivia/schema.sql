-- =============================================================================
-- Midnight Synapse Trivia (نبض المعرفة) — PostgreSQL / Supabase Schema
-- Compatible with PostgreSQL 14+ and Supabase Postgres
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Categories Catalog (14 Core + 4 Bonus)
CREATE TABLE IF NOT EXISTS categories (
    id              BIGSERIAL PRIMARY KEY,
    slug            TEXT NOT NULL UNIQUE,
    name_ar         TEXT NOT NULL,
    name_en         TEXT NOT NULL,
    description_ar  TEXT NOT NULL DEFAULT '',
    group_type      TEXT NOT NULL CHECK (group_type IN ('knowledge', 'visual', 'audio', 'bonus')),
    card_type       TEXT NOT NULL CHECK (card_type IN ('text', 'flag', 'photo', 'brand', 'character', 'audio')),
    icon_key        TEXT NOT NULL DEFAULT 'spark',
    accent_color    TEXT NOT NULL DEFAULT '#38BDF8',
    is_bonus        BOOLEAN NOT NULL DEFAULT FALSE,
    display_order   INTEGER NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_categories_group ON categories(group_type, display_order);

-- 2. Multimedia Questions Bank (180+ seeded Arabic questions)
CREATE TABLE IF NOT EXISTS questions (
    id                    TEXT PRIMARY KEY,
    category_slug         TEXT NOT NULL REFERENCES categories(slug) ON DELETE CASCADE,
    card_type             TEXT NOT NULL CHECK (card_type IN ('text', 'flag', 'photo', 'brand', 'character', 'audio')),
    difficulty            TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
    question_ar           TEXT NOT NULL,
    options_ar            JSONB NOT NULL,
    correct_index         INTEGER NOT NULL CHECK (correct_index >= 0 AND correct_index <= 3),
    explanation_ar        TEXT NOT NULL,
    hint_ar               TEXT,
    media_url             TEXT,
    media_fallback_label  TEXT,
    audio_url             TEXT,
    spoken_text           TEXT,
    lang_code             TEXT,
    lang_label_ar         TEXT,
    metadata              JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_options_array_len CHECK (jsonb_typeof(options_ar) = 'array' AND jsonb_array_length(options_ar) = 4),
    CONSTRAINT chk_audio_payload CHECK (
        card_type <> 'audio'
        OR (COALESCE(audio_url, '') <> '' OR (COALESCE(spoken_text, '') <> '' AND COALESCE(lang_code, '') <> ''))
    )
);

CREATE INDEX IF NOT EXISTS idx_questions_category ON questions(category_slug, difficulty);
CREATE INDEX IF NOT EXISTS idx_questions_card_type ON questions(card_type);

-- 3. Matches / Game Rooms (Solo FFA & 2-Team Battle)
CREATE TABLE IF NOT EXISTS matches (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_code               TEXT NOT NULL UNIQUE,
    mode                    TEXT NOT NULL CHECK (mode IN ('solo', 'team')),
    turn_mode               TEXT NOT NULL DEFAULT 'alternating' CHECK (turn_mode IN ('alternating', 'simultaneous')),
    stages_count            INTEGER NOT NULL DEFAULT 3 CHECK (stages_count >= 1 AND stages_count <= 10),
    questions_per_stage     INTEGER NOT NULL DEFAULT 5 CHECK (questions_per_stage >= 1 AND questions_per_stage <= 15),
    timer_seconds           INTEGER NOT NULL DEFAULT 15 CHECK (timer_seconds >= 5 AND timer_seconds <= 60),
    fairness_normalization  BOOLEAN NOT NULL DEFAULT TRUE,
    status                  TEXT NOT NULL DEFAULT 'lobby' CHECK (status IN ('lobby', 'playing', 'tie_breaker', 'finished')),
    winner_team_id          UUID,
    winner_player_id        UUID,
    mvp_player_id           UUID,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at             TIMESTAMPTZ
);

-- 4. Teams (Team A vs Team B for Team Battle matches)
CREATE TABLE IF NOT EXISTS teams (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id           UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    team_slot          TEXT NOT NULL CHECK (team_slot IN ('A', 'B')),
    name               TEXT NOT NULL,
    color              TEXT NOT NULL,
    raw_score          INTEGER NOT NULL DEFAULT 0 CHECK (raw_score >= 0),
    normalized_score   INTEGER NOT NULL DEFAULT 0 CHECK (normalized_score >= 0),
    stage_bonus_total  INTEGER NOT NULL DEFAULT 0 CHECK (stage_bonus_total >= 0),
    final_score        INTEGER NOT NULL DEFAULT 0 CHECK (final_score >= 0),
    UNIQUE (match_id, team_slot)
);

CREATE INDEX IF NOT EXISTS idx_teams_match ON teams(match_id);

-- 5. Players participating in a match
CREATE TABLE IF NOT EXISTS match_players (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id           UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    team_id            UUID REFERENCES teams(id) ON DELETE SET NULL,
    display_name       TEXT NOT NULL,
    avatar_emoji       TEXT NOT NULL DEFAULT '🧠',
    total_points       INTEGER NOT NULL DEFAULT 0 CHECK (total_points >= 0),
    correct_count      INTEGER NOT NULL DEFAULT 0 CHECK (correct_count >= 0),
    answered_count     INTEGER NOT NULL DEFAULT 0 CHECK (answered_count >= 0),
    total_response_ms  BIGINT NOT NULL DEFAULT 0 CHECK (total_response_ms >= 0),
    best_streak        INTEGER NOT NULL DEFAULT 0 CHECK (best_streak >= 0),
    current_streak     INTEGER NOT NULL DEFAULT 0 CHECK (current_streak >= 0),
    joined_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_match_players_match ON match_players(match_id);
CREATE INDEX IF NOT EXISTS idx_match_players_team ON match_players(team_id);

-- Deferred FK links from matches to winners / MVP
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_matches_winner_team') THEN
        ALTER TABLE matches ADD CONSTRAINT fk_matches_winner_team
            FOREIGN KEY (winner_team_id) REFERENCES teams(id) ON DELETE SET NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_matches_winner_player') THEN
        ALTER TABLE matches ADD CONSTRAINT fk_matches_winner_player
            FOREIGN KEY (winner_player_id) REFERENCES match_players(id) ON DELETE SET NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_matches_mvp_player') THEN
        ALTER TABLE matches ADD CONSTRAINT fk_matches_mvp_player
            FOREIGN KEY (mvp_player_id) REFERENCES match_players(id) ON DELETE SET NULL;
    END IF;
END $$;

-- 6. Stage Results (round-by-round breakdown with fairness normalization & bonuses)
CREATE TABLE IF NOT EXISTS stage_results (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id              UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    stage_number          INTEGER NOT NULL CHECK (stage_number >= 1),
    category_slug         TEXT NOT NULL REFERENCES categories(slug),
    team_a_raw            INTEGER NOT NULL DEFAULT 0,
    team_a_normalized     INTEGER NOT NULL DEFAULT 0,
    team_b_raw            INTEGER NOT NULL DEFAULT 0,
    team_b_normalized     INTEGER NOT NULL DEFAULT 0,
    stage_winner_slot     TEXT CHECK (stage_winner_slot IN ('A', 'B', 'tie') OR stage_winner_slot IS NULL),
    stage_winner_bonus    INTEGER NOT NULL DEFAULT 0,
    perfect_stage_awards  JSONB NOT NULL DEFAULT '[]'::jsonb,
    completed_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (match_id, stage_number)
);

CREATE INDEX IF NOT EXISTS idx_stage_results_match ON stage_results(match_id, stage_number);

-- 7. Individual Player Answer Log (full scoring telemetry)
CREATE TABLE IF NOT EXISTS player_answers (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id        UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    stage_number    INTEGER NOT NULL CHECK (stage_number >= 0),
    question_index  INTEGER NOT NULL CHECK (question_index >= 0),
    question_id     TEXT NOT NULL REFERENCES questions(id),
    player_id       UUID NOT NULL REFERENCES match_players(id) ON DELETE CASCADE,
    selected_index  INTEGER CHECK (selected_index >= 0 AND selected_index <= 3),
    is_correct      BOOLEAN NOT NULL DEFAULT FALSE,
    remaining_ms    INTEGER NOT NULL DEFAULT 0 CHECK (remaining_ms >= 0),
    base_pts        INTEGER NOT NULL DEFAULT 0 CHECK (base_pts >= 0),
    speed_pts       INTEGER NOT NULL DEFAULT 0 CHECK (speed_pts >= 0),
    streak_pts      INTEGER NOT NULL DEFAULT 0 CHECK (streak_pts >= 0),
    total_pts       INTEGER NOT NULL DEFAULT 0 CHECK (total_pts >= 0),
    answered_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (match_id, stage_number, question_index, player_id)
);

CREATE INDEX IF NOT EXISTS idx_player_answers_match ON player_answers(match_id, stage_number);
CREATE INDEX IF NOT EXISTS idx_player_answers_player ON player_answers(player_id);

-- 8. Reporting Views
CREATE OR REPLACE VIEW v_category_counts AS
SELECT
    c.slug,
    c.name_ar,
    c.name_en,
    c.group_type,
    c.card_type,
    c.is_bonus,
    COUNT(q.id) AS question_count
FROM categories c
LEFT JOIN questions q ON q.category_slug = c.slug
GROUP BY c.id
ORDER BY c.display_order ASC;

CREATE OR REPLACE VIEW v_match_team_mvp AS
SELECT
    p.match_id,
    p.team_id,
    t.team_slot,
    t.name AS team_name,
    p.id AS player_id,
    p.display_name,
    p.avatar_emoji,
    p.total_points,
    p.correct_count,
    p.answered_count,
    CASE WHEN p.answered_count > 0
         THEN ROUND((p.correct_count::numeric / p.answered_count::numeric) * 100, 1)
         ELSE 0 END AS accuracy_pct,
    CASE WHEN p.answered_count > 0
         THEN ROUND(p.total_response_ms::numeric / p.answered_count::numeric, 0)
         ELSE 0 END AS avg_response_ms,
    p.best_streak,
    ROW_NUMBER() OVER (
        PARTITION BY p.match_id, COALESCE(p.team_id::text, 'solo')
        ORDER BY p.total_points DESC, p.correct_count DESC, p.total_response_ms ASC
    ) AS team_rank
FROM match_players p
LEFT JOIN teams t ON t.id = p.team_id;

-- =============================================================================
-- Supabase Row Level Security (RLS) Notes:
-- Enable RLS on production deployments and scope writes through authenticated
-- RPCs or Edge Functions:
--   ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
--   CREATE POLICY "Public read categories" ON categories FOR SELECT USING (true);
--   ALTER TABLE questions ENABLE ROW LEVEL SECURITY;
--   CREATE POLICY "Public read questions" ON questions FOR SELECT USING (true);
-- =============================================================================
