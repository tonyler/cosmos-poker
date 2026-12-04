-- Deposit-to-join model: each paid table registration requires an on-chain deposit.
-- Players no longer hold a persistent balance; money flows deposit → escrow → winner.

-- Per-registration deposit codes. The user sends ATOM with memo "J<join_code>"
-- (7 chars total; memo codes are 6 chars so there is no ambiguity).
-- The chain watcher matches the deposit, credits the user's ledger,
-- confirms this row, and the API's poll endpoint calls register().
CREATE TABLE join_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sng_id          uuid NOT NULL REFERENCES sngs(id) ON DELETE RESTRICT,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  join_code       text NOT NULL CONSTRAINT join_requests_join_code_key UNIQUE,
  amount_uatom    bigint NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CONSTRAINT join_requests_status_check
                    CHECK (status IN ('pending', 'confirmed', 'expired')),
  -- The Cosmos address that sent the deposit — used for auto-payout on win.
  sender_address  text,
  txhash          text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  confirmed_at    timestamptz,
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);
-- Fast lookup by code (watcher hot path, only pending rows matter)
CREATE INDEX join_requests_join_code_idx ON join_requests (join_code) WHERE status = 'pending';
-- For the API's "my join request for this sng" query
CREATE INDEX join_requests_sng_user_idx ON join_requests (sng_id, user_id);
-- For the auto-payout query after a game finishes
CREATE INDEX join_requests_sng_confirmed_idx ON join_requests (sng_id) WHERE status = 'confirmed';
