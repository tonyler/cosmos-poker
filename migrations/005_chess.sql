-- Chess support: add game_type to room_registry, create chess_matches and chess_histories.

-- Extend room_registry to distinguish chess rooms from poker rooms.
-- Existing rows are poker; default keeps them untouched. The initial chess
-- schema may already exist on hosts that applied the SQL before migration tracking.
ALTER TABLE room_registry
  ADD COLUMN IF NOT EXISTS game_type text NOT NULL DEFAULT 'poker'
    CONSTRAINT room_registry_game_type_check CHECK (game_type IN ('poker', 'chess'));

CREATE INDEX IF NOT EXISTS room_registry_game_type_index ON room_registry (game_type)
  WHERE game_type = 'chess';

-- ── Chess matches ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS chess_matches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status          text NOT NULL DEFAULT 'open'
                  CONSTRAINT chess_matches_status_check CHECK (status IN
                    ('open', 'running', 'finished', 'cancelled')),
  creator_id      uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  joiner_id       uuid REFERENCES users(id) ON DELETE RESTRICT,
  white_user_id   uuid REFERENCES users(id) ON DELETE RESTRICT,
  black_user_id   uuid REFERENCES users(id) ON DELETE RESTRICT,
  buyin_uatom     bigint NOT NULL DEFAULT 0
                  CONSTRAINT chess_matches_buyin_check CHECK (buyin_uatom >= 0),
  fee_uatom       bigint NOT NULL DEFAULT 0
                  CONSTRAINT chess_matches_fee_check CHECK (fee_uatom >= 0),
  prize_pool_uatom bigint NOT NULL DEFAULT 0,
  -- { initialTimeMs: number, incrementMs: number }
  time_control    jsonb NOT NULL,
  result          text CONSTRAINT chess_matches_result_check CHECK (result IN ('white', 'black', 'draw')),
  winner_id       uuid REFERENCES users(id) ON DELETE RESTRICT,
  result_reason   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  cancelled_at    timestamptz
);
CREATE INDEX IF NOT EXISTS chess_matches_creator_id_index ON chess_matches (creator_id);
CREATE INDEX IF NOT EXISTS chess_matches_joiner_id_index  ON chess_matches (joiner_id) WHERE joiner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS chess_matches_open_index ON chess_matches (created_at DESC) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS chess_matches_running_creator_index ON chess_matches (creator_id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS chess_matches_running_joiner_index  ON chess_matches (joiner_id)  WHERE status = 'running';

-- ── Chess histories ───────────────────────────────────────────────────────────

-- PGN record written when a match finishes (parallel to hand_histories).
CREATE TABLE IF NOT EXISTS chess_histories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id   text NOT NULL CONSTRAINT chess_histories_match_id_key UNIQUE,
  pgn        text NOT NULL,
  event_log  jsonb NOT NULL DEFAULT '[]',
  final_fen  text NOT NULL DEFAULT '',
  result     jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
