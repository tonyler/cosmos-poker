-- Isolated queue for player buy-in x/feegrant sponsorship.
-- Keyless API processes only enqueue pending rows; only the isolated wallet
-- worker holds WALLET_SPONSOR_MNEMONIC and broadcasts MsgGrantAllowance.
CREATE TABLE wallet_feegrants (
  ticket text PRIMARY KEY REFERENCES wallet_tickets(memo),
  user_id uuid NOT NULL REFERENCES users(id),
  grantee text NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','failed','expired')),
  tx_hash text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wallet_feegrants_pending ON wallet_feegrants(created_at) WHERE status = 'pending';
CREATE INDEX wallet_feegrants_user_rate ON wallet_feegrants(user_id, created_at DESC);
CREATE INDEX wallet_feegrants_grantee_rate ON wallet_feegrants(grantee, created_at DESC);

-- Live sponsor fee reserve telemetry updated by the wallet worker for /health.
ALTER TABLE wallet_cursor
  ADD COLUMN fee_available_uatom bigint,
  ADD COLUMN fee_min_reserve_uatom bigint,
  ADD COLUMN fee_warn_uatom bigint,
  ADD COLUMN fee_updated_at timestamptz;
