-- Extensible game registry support for wallet_tickets and room_registry.
-- Keeps sng_id / chess_id foreign keys intact for existing games while letting
-- future board game modules reuse the exact same escrow journal and room registry.

ALTER TABLE wallet_tickets
  ADD COLUMN IF NOT EXISTS game_type text,
  ADD COLUMN IF NOT EXISTS game_id uuid;

ALTER TABLE wallet_tickets DISABLE TRIGGER protect_tickets;

UPDATE wallet_tickets
SET
  game_type = CASE WHEN sng_id IS NOT NULL THEN 'poker' ELSE 'chess' END,
  game_id = COALESCE(sng_id, chess_id)
WHERE game_type IS NULL OR game_id IS NULL;

ALTER TABLE wallet_tickets ENABLE TRIGGER protect_tickets;

CREATE OR REPLACE FUNCTION wallet_tickets_sync_game_ref() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.game_type IS NULL AND NEW.sng_id IS NOT NULL THEN
    NEW.game_type := 'poker';
    NEW.game_id := NEW.sng_id;
  ELSIF NEW.game_type IS NULL AND NEW.chess_id IS NOT NULL THEN
    NEW.game_type := 'chess';
    NEW.game_id := NEW.chess_id;
  ELSIF NEW.game_type = 'poker' AND NEW.sng_id IS NULL THEN
    NEW.sng_id := NEW.game_id;
  ELSIF NEW.game_type = 'chess' AND NEW.chess_id IS NULL THEN
    NEW.chess_id := NEW.game_id;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS sync_wallet_ticket_game_ref ON wallet_tickets;
CREATE TRIGGER sync_wallet_ticket_game_ref BEFORE INSERT ON wallet_tickets
  FOR EACH ROW EXECUTE FUNCTION wallet_tickets_sync_game_ref();

ALTER TABLE wallet_tickets
  ALTER COLUMN game_type SET NOT NULL,
  ALTER COLUMN game_id SET NOT NULL;

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'wallet_tickets'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%num_nonnulls%'
  LOOP
    EXECUTE format('ALTER TABLE wallet_tickets DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE wallet_tickets
  DROP CONSTRAINT IF EXISTS wallet_tickets_game_type_check,
  ADD CONSTRAINT wallet_tickets_game_type_check CHECK (game_type ~ '^[a-z][a-z0-9_-]{1,31}$'),
  DROP CONSTRAINT IF EXISTS wallet_tickets_game_ref_check,
  ADD CONSTRAINT wallet_tickets_game_ref_check CHECK (
    (game_type = 'poker' AND sng_id = game_id AND chess_id IS NULL) OR
    (game_type = 'chess' AND chess_id = game_id AND sng_id IS NULL) OR
    (game_type NOT IN ('poker', 'chess') AND sng_id IS NULL AND chess_id IS NULL)
  );

DROP INDEX IF EXISTS wallet_active_ticket;
CREATE UNIQUE INDEX wallet_active_ticket ON wallet_tickets (game_type, game_id, user_id)
  WHERE status IN ('pending', 'held');
CREATE INDEX IF NOT EXISTS wallet_tickets_game_idx ON wallet_tickets (game_type, game_id);

-- Allow any valid game module identifier in room_registry without further DDL.
ALTER TABLE room_registry
  DROP CONSTRAINT IF EXISTS room_registry_game_type_check,
  ADD CONSTRAINT room_registry_game_type_check CHECK (game_type ~ '^[a-z][a-z0-9_-]{1,31}$');
