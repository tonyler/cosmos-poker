-- The whole database. Later changes go in new numbered files next to this one.

-- ── Players and money ────────────────────────────────────────────────────────

-- The house is telegram_id 0: the other side of every buy-in, fee and payout,
-- so the ledger always sums to zero.
CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_id           bigint NOT NULL CONSTRAINT users_telegram_id_key UNIQUE,
  -- Deposit memo that routes an on-chain transfer to this player.
  memo_code             text NOT NULL CONSTRAINT users_memo_code_key UNIQUE,
  first_name            text,
  username              text,
  photo_url             text,
  notifications_enabled boolean NOT NULL DEFAULT false,
  self_excluded_until   timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now()
);

-- Append-only. A balance is the sum of a user's entries, in two pockets:
-- cash (deposits, and winnings from other players' cash; withdrawable) and
-- bonus (the welcome bonus, and winnings from bonus money; playable only).
CREATE TABLE ledger_entries (
  id              bigserial PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount_uatom    bigint NOT NULL,
  pocket          text NOT NULL DEFAULT 'cash' CONSTRAINT ledger_entries_pocket_check CHECK (pocket IN ('cash', 'bonus')),
  reason          text NOT NULL CONSTRAINT ledger_entries_reason_check CHECK (reason IN
                    ('deposit', 'withdrawal', 'withdrawal_gas', 'buyin', 'payout', 'entry_fee', 'welcome_bonus', 'adjustment')),
  ref_type        text,
  ref_id          text,
  idempotency_key text NOT NULL CONSTRAINT ledger_entries_idempotency_key_key UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entries_user_id_created_at_index ON ledger_entries (user_id, created_at);

-- Things a person has to look at (see notify()). Resolved from the admin page
-- or `pnpm admin`.
CREATE TABLE alerts (
  id          bigserial PRIMARY KEY,
  reason      text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX alerts_open_index ON alerts (created_at) WHERE resolved_at IS NULL;

CREATE TABLE admin_actions (
  id          bigserial PRIMARY KEY,
  operator    text NOT NULL,
  command     text NOT NULL,
  target_type text,
  target_id   text,
  detail      jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ── Games ────────────────────────────────────────────────────────────────────

-- Chips and blinds. The active template is the default every new game copies;
-- each game gets its own inactive copy with its buy-in.
CREATE TABLE sng_templates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  buyin_uatom     bigint NOT NULL,
  fee_uatom       bigint NOT NULL,
  max_players     integer NOT NULL,
  starting_chips  integer NOT NULL,
  -- [{ level, smallBlind, bigBlind, ante, durationMs }], level from 0
  blind_structure jsonb NOT NULL,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sng_templates_amounts_check CHECK (
    buyin_uatom >= 0 AND fee_uatom >= 0 AND max_players BETWEEN 2 AND 36 AND starting_chips > 0)
);

-- A game: a table (Sit & Go), a tournament (starts_at set), or one of a
-- tournament's tables (parent_id and round set).
CREATE TABLE sngs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id      uuid NOT NULL REFERENCES sng_templates(id) ON DELETE RESTRICT,
  status           text NOT NULL DEFAULT 'registering' CONSTRAINT sngs_status_check CHECK (status IN
                     ('registering', 'starting', 'running', 'finished', 'cancelled', 'needs_review')),
  prize_pool_uatom bigint NOT NULL DEFAULT 0,
  -- The part of the prize pool that is bonus money: paid out as bonus.
  prize_pool_bonus_uatom bigint NOT NULL DEFAULT 0,
  allow_bots       boolean NOT NULL DEFAULT false,
  starts_at        timestamptz,
  parent_id        uuid REFERENCES sngs(id),
  round            integer,
  created_at       timestamptz NOT NULL DEFAULT now(),
  started_at       timestamptz,
  finished_at      timestamptz,
  cancelled_at     timestamptz,
  CONSTRAINT sngs_tournament_check CHECK ((parent_id IS NULL) = (round IS NULL) AND (starts_at IS NULL OR parent_id IS NULL))
);
CREATE INDEX sngs_parent_id_index ON sngs (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX sngs_starts_at_index ON sngs (starts_at) WHERE starts_at IS NOT NULL AND status IN ('registering', 'running');

-- While a game is registering, a registration only reserves the buy-in;
-- money moves when it starts.
CREATE TABLE sng_registrations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sng_id          uuid NOT NULL REFERENCES sngs(id) ON DELETE RESTRICT,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  seat_index      integer,
  registered_at   timestamptz NOT NULL DEFAULT now(),
  unregistered_at timestamptz,
  finish_place    integer,
  payout_uatom    bigint,
  CONSTRAINT sng_registrations_sng_user_unique UNIQUE (sng_id, user_id)
);
CREATE UNIQUE INDEX sng_registrations_sng_id_seat_index_unique_index ON sng_registrations (sng_id, seat_index) WHERE seat_index IS NOT NULL;
-- A player's own games: balance, conflicts and history all look them up, and
-- serializable registrations conflict far less with an index to lock on.
CREATE INDEX sng_registrations_user_id_index ON sng_registrations (user_id) WHERE unregistered_at IS NULL;

-- A game whose room should be running. The gateway starts every 'running'
-- room it doesn't have, so this row is the commitment to play.
CREATE TABLE room_registry (
  table_id     text PRIMARY KEY,
  sng_id       text NOT NULL,
  -- restart: deal again from the start (an admin's call); the gateway does it.
  status       text NOT NULL DEFAULT 'running' CONSTRAINT room_registry_status_check CHECK (status IN
                 ('running', 'restart', 'finished', 'needs_review', 'cancelled')),
  table_config jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hand_histories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sng_id      text NOT NULL,
  table_id    text NOT NULL CONSTRAINT hand_histories_table_id_key UNIQUE,
  event_log   jsonb NOT NULL,
  final_state jsonb NOT NULL,
  placements  jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- The bot's lobby post for an open game, edited as seats fill.
CREATE TABLE sng_announcements (
  sng_id     uuid PRIMARY KEY,
  chat_id    bigint NOT NULL,
  message_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Chain ────────────────────────────────────────────────────────────────────

-- How far the deposit watcher has read the chain. One row.
CREATE TABLE chain_cursor (
  id           integer PRIMARY KEY CONSTRAINT chain_cursor_one_row CHECK (id = 1),
  last_height  bigint NOT NULL DEFAULT 0,
  chain_height bigint,
  polled_at    timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Deposits whose memo matched no player, waiting for an operator.
CREATE TABLE unmatched_deposits (
  id               bigserial PRIMARY KEY,
  txhash           text NOT NULL,
  msg_index        integer NOT NULL,
  sub_index        integer NOT NULL DEFAULT 0,
  from_address     text NOT NULL,
  amount_uatom     bigint NOT NULL,
  memo             text,
  height           bigint NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CONSTRAINT unmatched_deposits_status_check CHECK (status IN
                     ('pending', 'resolved', 'refunded')),
  resolved_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at       timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz,
  CONSTRAINT unmatched_deposits_unique_tx UNIQUE (txhash, msg_index, sub_index)
);

CREATE TABLE withdrawals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount_uatom    bigint NOT NULL,
  fee_uatom       bigint NOT NULL,
  net_uatom       bigint NOT NULL,
  to_address      text NOT NULL,
  status          text NOT NULL CONSTRAINT withdrawals_status_check CHECK (status IN
                    ('requested', 'signing', 'broadcast', 'confirmed', 'failed', 'needs_review')),
  txhash          text,
  sequence        bigint,
  failure_reason  text,
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX withdrawals_txhash_unique_index ON withdrawals (txhash) WHERE txhash IS NOT NULL;
CREATE UNIQUE INDEX withdrawals_user_id_idempotency_key_unique_index ON withdrawals (user_id, idempotency_key);
CREATE INDEX withdrawals_user_id_status_index ON withdrawals (user_id, status);

-- ── Starting rows ────────────────────────────────────────────────────────────

INSERT INTO users (telegram_id, memo_code) VALUES (0, 'HOUSE');
INSERT INTO chain_cursor (id) VALUES (1);

-- Every game copies these chips and blinds: 1500 chips, levels every 3 minutes.
INSERT INTO sng_templates (name, buyin_uatom, fee_uatom, max_players, starting_chips, blind_structure) VALUES
  ('Default', 1000000, 0, 6, 1500, '[
    {"level": 0, "smallBlind": 10,  "bigBlind": 20,  "ante": 0, "durationMs": 180000},
    {"level": 1, "smallBlind": 15,  "bigBlind": 30,  "ante": 0, "durationMs": 180000},
    {"level": 2, "smallBlind": 25,  "bigBlind": 50,  "ante": 0, "durationMs": 180000},
    {"level": 3, "smallBlind": 50,  "bigBlind": 100, "ante": 0, "durationMs": 180000},
    {"level": 4, "smallBlind": 75,  "bigBlind": 150, "ante": 0, "durationMs": 180000},
    {"level": 5, "smallBlind": 100, "bigBlind": 200, "ante": 0, "durationMs": 180000},
    {"level": 6, "smallBlind": 150, "bigBlind": 300, "ante": 0, "durationMs": 180000},
    {"level": 7, "smallBlind": 200, "bigBlind": 400, "ante": 0, "durationMs": 180000}
  ]');
