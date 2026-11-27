-- A chess action is acknowledged only after its resulting position is durable.
ALTER TABLE room_registry ADD COLUMN chess_state jsonb;

-- Early chess rooms stored the color assignment only in the room configuration.
UPDATE chess_matches AS m
SET white_user_id = (r.table_config->>'whiteUserId')::uuid,
    black_user_id = (r.table_config->>'blackUserId')::uuid
FROM room_registry AS r
WHERE r.game_type = 'chess' AND r.table_id = m.id::text
  AND m.white_user_id IS NULL AND m.black_user_id IS NULL;

CREATE INDEX chess_matches_finished_participants_index
  ON chess_matches (finished_at DESC)
  WHERE status = 'finished';
