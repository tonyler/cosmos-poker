-- The last block a withdrawal's tx can be included in. Past it, an unconfirmed
-- withdrawal can never land, so the worker can refund it safely.
ALTER TABLE withdrawals ADD COLUMN timeout_height bigint;
