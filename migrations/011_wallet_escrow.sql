-- Strict separation from both pre-existing account balances and contract games.
-- No backfill: old games can never acquire a second settlement path.
ALTER TABLE sngs ADD COLUMN wallet_creator uuid REFERENCES users(id),
  ADD CONSTRAINT sng_wallet_only CHECK (wallet_creator IS NULL OR (escrow_contract IS NULL AND NOT allow_bots));
ALTER TABLE chess_matches ADD COLUMN wallet_escrow boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT chess_wallet_only CHECK (NOT wallet_escrow OR
    (escrow_contract IS NULL AND NOT bot_match AND fee_uatom = 0 AND buyin_uatom > 0));

-- One dedicated wallet and asset per database, fixed at initialisation.
CREATE TABLE wallet_cursor (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  chain_id text NOT NULL, denom text NOT NULL, address text NOT NULL,
  sponsor text NOT NULL CHECK (sponsor <> address),
  confirmations integer NOT NULL CHECK (confirmations >= 2),
  start_height bigint NOT NULL CHECK (start_height > 0),
  gas bigint NOT NULL CHECK (gas > 0), gas_fee bigint NOT NULL CHECK (gas_fee > 0),
  height bigint NOT NULL CHECK (height >= 0),
  healthy_at timestamptz
);

CREATE TABLE wallet_tickets (
  memo text PRIMARY KEY CHECK (memo ~ '^M[0-9a-f]{32}$'),
  sng_id uuid REFERENCES sngs(id), chess_id uuid REFERENCES chess_matches(id),
  CHECK (num_nonnulls(sng_id, chess_id) = 1),
  user_id uuid NOT NULL REFERENCES users(id),
  sender text NOT NULL, amount bigint NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','held','expired','refunded','settled')),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes'
);
CREATE UNIQUE INDEX wallet_active_ticket ON wallet_tickets (COALESCE(sng_id,chess_id),user_id)
  WHERE status IN ('pending','held');
CREATE INDEX wallet_expiry ON wallet_tickets(expires_at) WHERE status = 'pending';

-- Immutable inbound journal. One supported transfer per tx. Unrecognised receipts
-- are held for review, never credited to a guessed sender or spendable balance.
CREATE TABLE wallet_receipts (
  hash text PRIMARY KEY CHECK (hash ~ '^[0-9A-F]{64}$'),
  height bigint NOT NULL CHECK (height > 0),
  memo text NOT NULL, sender text, amount numeric(78,0) NOT NULL CHECK (amount >= 0),
  disposition text NOT NULL CHECK (disposition IN ('held','refund','review')),
  ticket text REFERENCES wallet_tickets(memo),
  CHECK ((disposition = 'review') = (ticket IS NULL)),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX wallet_one_funding ON wallet_receipts(ticket) WHERE disposition = 'held';

-- Immutable obligations. Each row moves principal from a receipt or pot to
-- a player's payable. No fee field, no legacy withdrawal or user balance credit.
CREATE TABLE wallet_payments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket text NOT NULL REFERENCES wallet_tickets(memo),
  kind text NOT NULL CHECK (kind IN ('refund','prize')),
  receipt text UNIQUE REFERENCES wallet_receipts(hash),
  CHECK ((kind = 'refund') = (receipt IS NOT NULL)),
  amount bigint NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX wallet_one_prize ON wallet_payments(ticket) WHERE kind = 'prize';

-- Commit the signed bytes before broadcast. A serial signer may have at most
-- one unresolved sequence. A confirmed obligation is never signed again.
CREATE TABLE wallet_attempts (
  hash text PRIMARY KEY CHECK (hash ~ '^[0-9A-F]{64}$'),
  payment_id bigint NOT NULL REFERENCES wallet_payments(id),
  signed_tx bytea NOT NULL, sequence bigint NOT NULL CHECK (sequence >= 0),
  timeout_height bigint NOT NULL CHECK (timeout_height > 0),
  status text NOT NULL DEFAULT 'signed' CHECK (status IN ('signed','confirmed','failed','expired','review')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX wallet_one_inflight ON wallet_attempts ((true)) WHERE status IN ('signed','review');
CREATE UNIQUE INDEX wallet_no_double_pay ON wallet_attempts(payment_id) WHERE status IN ('signed','confirmed','review');
CREATE INDEX wallet_attempt_history ON wallet_attempts(payment_id);

-- Inventory for manual recovery; never assume that the old operator column
-- contains the contract address, or that its escrow is held by this wallet.
CREATE VIEW legacy_escrow_review AS
  SELECT 'poker' AS game, id, status, escrow_contract FROM sngs
    WHERE escrow_contract IS NOT NULL AND NOT contract_settled
  UNION ALL
  SELECT 'chess', id, status, escrow_contract FROM chess_matches
    WHERE escrow_contract IS NOT NULL AND NOT contract_settled;

CREATE VIEW legacy_join_review AS
  SELECT j.id,j.sng_id,j.status,j.txhash,j.amount_uatom::text AS amount
  FROM join_requests j JOIN sngs s ON s.id=j.sng_id
  WHERE j.status='pending' OR (j.status='confirmed' AND s.status NOT IN ('finished','cancelled'));

-- Prevent mutation of the recipient, signed payload or funding history.
CREATE FUNCTION wallet_protect_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND TG_TABLE_NAME IN ('wallet_tickets','wallet_attempts') THEN
    IF (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status') AND (
      (OLD.status='pending' AND NEW.status IN ('held','expired')) OR
      (OLD.status='held' AND NEW.status IN ('refunded','settled')) OR
      (OLD.status IN ('signed','review') AND NEW.status IN ('confirmed','failed','expired','review'))
    ) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Immutable wallet journal entry';
END $$;
CREATE TRIGGER protect_receipts BEFORE UPDATE OR DELETE ON wallet_receipts
  FOR EACH ROW EXECUTE FUNCTION wallet_protect_journal();
CREATE TRIGGER protect_payments BEFORE UPDATE OR DELETE ON wallet_payments
  FOR EACH ROW EXECUTE FUNCTION wallet_protect_journal();
CREATE TRIGGER protect_attempts BEFORE UPDATE OR DELETE ON wallet_attempts
  FOR EACH ROW EXECUTE FUNCTION wallet_protect_journal();
CREATE TRIGGER protect_tickets BEFORE UPDATE OR DELETE ON wallet_tickets
  FOR EACH ROW EXECUTE FUNCTION wallet_protect_journal();
