-- Tracks whether a game uses on-chain escrow instead of internal ledger.
-- When set, deposits go to the contract and winners claim from it directly.
ALTER TABLE sngs ADD COLUMN escrow_contract text;

-- Set after the operator calls settle_game on the contract.
ALTER TABLE sngs ADD COLUMN contract_settled boolean NOT NULL DEFAULT false;

-- The game-level seed for provable fairness. Committed as sha256(seed) on-chain at creation,
-- revealed at settlement so anyone can verify the shuffle.
ALTER TABLE sngs ADD COLUMN escrow_seed text;
