-- Sandbox seed, run by `sb up` after migrations. Idempotent.
--
-- Production has an operator-created active SNG template; player tables clone
-- its chips/blinds/payouts. A fresh sandbox DB has none, so create one here.
-- Change values freely; `sb reset` (or deactivating this row) reseeds.

INSERT INTO sng_templates
  (name, buyin_uatom, fee_uatom, max_players, max_per_table, starting_chips, blind_structure, payout_structure, active)
SELECT
  'Sandbox default', 1000000, 0, 2, 6, 1500,
  '[{"level":0,"smallBlind":10,"bigBlind":20,"ante":0,"durationMs":180000},
    {"level":1,"smallBlind":15,"bigBlind":30,"ante":0,"durationMs":180000},
    {"level":2,"smallBlind":25,"bigBlind":50,"ante":0,"durationMs":180000},
    {"level":3,"smallBlind":50,"bigBlind":100,"ante":0,"durationMs":180000},
    {"level":4,"smallBlind":75,"bigBlind":150,"ante":0,"durationMs":180000},
    {"level":5,"smallBlind":100,"bigBlind":200,"ante":0,"durationMs":180000},
    {"level":6,"smallBlind":150,"bigBlind":300,"ante":0,"durationMs":180000},
    {"level":7,"smallBlind":200,"bigBlind":400,"ante":0,"durationMs":180000}]'::jsonb,
  '[{"place":1,"pctBps":10000}]'::jsonb,
  true
WHERE NOT EXISTS (SELECT 1 FROM sng_templates WHERE active = true);
