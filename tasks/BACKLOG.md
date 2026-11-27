# Backlog

Priority order. Agents: pick from top, update status, add new items as discovered.

## In Progress

## Up Next


## Done

- [x] `@research` Competitor UX audit: PokerStars, GGPoker, ClubGG mobile flows
- [x] `@wallet` Deposit flow: QR instructions, transfer confirmation, and actionable errors (frontend tests)
- [x] `@game` SNG full game loop: deal → betting → showdown → payout (isolated end-to-end ledger verification)
- [x] `@ui` Lobby screen: table list, stake filters, join flow (frontend tests)
- [x] `@infra` Rate limiting on registered API routes
- [x] `@infra` reconcileSolvency cron — verified clean (fail-closed, mainnet only, chain alerts wired)
- [x] `@infra` Input validation and error handling — all endpoints covered, no stack traces to users; UUID path params validated (404 not 500 for malformed IDs)
- [x] `@infra` Sandbox Redis blocker — installed redis-server v7.0.15, smoke 4/4 ✔
- [x] `@wallet` Withdrawal flow: amount and fee review, explicit confirmation, and pending status (frontend tests)
- [x] `@ui` Error states: human-readable messages throughout (network errors, API errors, WaitingRoom blank state, History silent fail, TableScreen rejected reasons)
- [x] `@ui` Mobile responsiveness: 360px audit, ActionBar overflow, preconnect, safe areas
- [x] `@ui` Performance: React.lazy code-split (TableScreen/Wallet/Result/HandHistory), manualChunks — initial bundle 105KB gz (was 733KB gz)
- [x] `@game` Hand history: visible to player post-game — HandHistory screen (per-hand cards/board/winner), api.handHistory(), Result "View hand history" button; parseHands extracted to lib/handHistory.ts (6 unit tests); 8 API integration tests for GET /api/sngs/:id/hand-history (auth, participant-only, post-game-only)

