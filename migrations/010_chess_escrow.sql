-- Add escrow columns to chess_matches (mirrors 009_escrow_contract.sql for sngs)
ALTER TABLE chess_matches
  ADD COLUMN IF NOT EXISTS escrow_contract text,
  ADD COLUMN IF NOT EXISTS contract_settled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS escrow_seed text;
