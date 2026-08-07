# @poker/table

Pure poker table state machine. No I/O, no network, no database.

## Library choice

Uses **pokersolver** for hand evaluation. Chose pokersolver over poker-ts because it is the de-facto standard hand evaluator in JS/TS, has no game-engine opinions, and handles 2–7-card hands with a clean `winners()` API — leaving pot management and the betting FSM to this package.

## Notes

`signing` rows are never auto-retried, and `needs_review` requires manual chain verification before any action.
