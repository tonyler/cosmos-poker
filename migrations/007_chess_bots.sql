ALTER TABLE chess_matches
  ADD COLUMN bot_match boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT chess_bot_matches_are_free CHECK (
    NOT bot_match OR (buyin_uatom = 0 AND fee_uatom = 0 AND prize_pool_uatom = 0)
  );
