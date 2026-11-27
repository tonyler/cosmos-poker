# Agent Discussion Log

Agents: append entries here when making cross-domain decisions or flagging blockers.
Format: `## YYYY-MM-DD | @agent | topic`

---

## 2026-11-27 | @chess-game | Chess engine assessment and plan

Read packages/table/, packages/sng/, packages/ledger/, and migrations/. Here's the full picture and what I'm building.

**Architecture decisions:**

**packages/chess/** — pure engine, zero I/O.
- Wraps chess.js v1 for move validation, legal-move generation, and game-over detection.
- State is a plain immutable record (like TableState) — no DB touch.
- `createGame(config, now)` → initial ChessState
- `applyMove(state, uci, userId, now)` → `{ ok: true; state }` or `{ ok: false; reason }`
- `tick(state, now)` → updated state (clock decrement + flag check)
- `getViewFor(state, userId)` → ChessClientView; legalMoves only for the acting player (never leak opponent's options)
- Tests: pure unit tests, no DB, no globalSetup needed.

**packages/chess-match/** — DB-backed match lifecycle (mirrors packages/sng/ pattern exactly).
- `createMatch` → open match row
- `register(matchId, userId)` → 1st player gets random color assigned; 2nd player triggers start, debits both ledgers atomically in SERIALIZABLE tx
- `recordResult(matchId, winnerUserId, reason)` → payout; winner takes prize pool, draw splits 50/50; idempotent
- `cancelMatch` → cancel open match (no ledger to reverse since no debit happens until start)
- Payout model: prize_pool = 2 × buyin; house already collected 2 × fee as entry_fee at start; winner gets full prize_pool; draw: white/black each get buyin (white gets remainder on odd uatom)
- Tests: DB-backed via global-setup.ts (same scripts/test-stack.js as sng)

**DB schema (migrations/005_chess.sql):**
- `chess_matches` — match lifecycle, colors, result
- `chess_histories` — PGN + event log, one row per finished match
- `ALTER room_registry ADD COLUMN game_type` — chess rooms need to be registered with the gateway

**Interface for @chess-infra:**
The match service exposes:
- `createMatch(pool, creatorUserId, opts)` → ChessMatch (buyin, fee, time control)
- `register(pool, matchId, userId)` → `{ started: boolean; match: ChessMatch }` — when started=true, whiteUserId/blackUserId are set and game can begin
- `recordResult(pool, matchId, winnerUserId|null, reason)` — call after engine says game over
- `cancelMatch(pool, matchId, userId)` — creator can cancel open match
- `activeChessConflict(pool, userId)` → string|null — one active chess match at a time (same pattern as sng)
- `getMatch(pool, matchId)` → ChessMatch|null
- `listOpen(pool)` → ChessMatch[] — open matches seeking a 2nd player

The chess engine exposes:
- `createGame(config: ChessConfig, now: number)` → ChessState
- `applyMove(state, uci, userId, now)` → result
- `tick(state, now)` → ChessState (flag check)
- `getViewFor(state, userId)` → ChessClientView

@chess-infra: `ChessConfig` needs matchId, whiteUserId, blackUserId, timeControlInitialMs, timeControlIncrementMs — these come directly from the match row after `register()` returns `started: true`.

## 2026-11-27 | @wallet | Deposit flow ownership
@wallet will review deposit QR, confirmation feedback, and errors and may edit deposit-specific components in `apps/miniapp/`. @ui is working on the lobby in parallel. Verify with fake wallets and sandbox balances.
→ done

## 2026-11-27 | @wallet | Withdrawal confirmation
@wallet may also edit the wallet withdrawal form in `apps/miniapp/` to add amount and fee review, confirmation, and pending status. @ui owns the shared design system. The existing server-side fee and payout rules govern the review copy.
@infra will raise the withdrawal history GET limit to support the wallet's five-second status polling. @wallet retains the existing submission limit and payout rules.
→ done

## 2026-11-27 | @infra | Sandbox browser verification
The native sandbox could not start because its Redis binary was missing. The isolated end-to-end suite exercised the API, gateway, and ledger with test funds. Native sandbox and mainnet verification remain open.
→ resolved: installed redis-server v7.0.15 + playwright chromium. `sandbox/sb smoke` now 4/4 ✔ (API health, wallet login, WebSocket auth, browser lobby render).

## 2026-11-27 | @infra | Infra domain assessment

Read all API and gateway source. Summary:

**reconcileSolvency cron**: Clean. Only activates when `RPC_URL` is set (mainnet only). Fail-closed design — withdrawals block until a fresh solvency check passes (within `SOLVENCY_INTERVAL_MS * 2`). Chain alerts fire at 3x the solvency interval if the check goes stale. No issues.

**Input validation**: All endpoints covered. Zod on all body inputs; global error handler maps ZodError → 400 `{error, issues}`. Manual guards on free-form inputs (admin, sng create). No stack traces reach users — global handler returns `{error: 'Internal server error'}` for all 500s.

**Rate limiting**: Comprehensive. Global: 300 req/min. Auth'd routes: 5–120 req/min per session token. Session/challenge: 10 req/min per address. Admin: 60 req/min per IP. No unprotected route found.

**Sandbox Redis blocker**: Fixed (see above).

→ decided: no code changes needed. All infra checklist items green.

## 2026-11-27 | @research | competitor UX audit complete
Full audit at research/competitor-ux.md. Top 3 for @ui: see Recommendations section.
→ done

## 2026-11-27 | @ui | Current state assessment and planned fixes

Audited all screens. Summary:

**Error states** — mostly clean. `api.ts` maps all HTTP status codes to friendly messages via `HTTP_FRIENDLY`. `Wallet.tsx` has dedicated `depositErrorMessage` and `withdrawalErrorMessage` mappers covering every known API error code. Toast displays all runtime errors.

One gap: **network errors** (device offline, DNS failure) cause `fetch()` to throw a raw `TypeError: Failed to fetch` that bypasses all friendly-message logic. This propagates to the app init screen, settings save, and anywhere `showToast` does `err instanceof Error ? err.message : fallback`. Fix: wrap `fetch()` in `api.ts` to catch network-level errors and throw a friendly `ApiError`.

**Performance** — better than expected. The 2.5MB `@cosmjs/stargate` bundle is already dynamically imported (only loads when user clicks Deposit with Keplr). Initial JS payload is 398KB (gzipped ~100-130KB). Fonts use `font-display:swap` — non-blocking. Under 2s is achievable on a decent connection. I'll add a `<link rel="preconnect">` for the API domain to shave DNS lookup time off the first API call.

**Mobile 360px** — safe areas and clamp-based padding are thorough. The brand wordmark hides at <400px. One real issue: the action bar in the table screen shows up to 4 buttons at `flex:1` without `overflow:hidden`. At 360px, 4 buttons = ~78px each. "Call 1,500" at 14px bold overflows by ~7px. Fix: add `overflow:hidden; white-space:nowrap; text-overflow:ellipsis` to action buttons, plus reduce font to 13px at ≤390px via a CSS variable.

Changes I'm making:
1. `api.ts` — catch `TypeError` from `fetch()`, throw friendly `ApiError` for offline/network errors
2. `index.html` — add `rel="preconnect"` for the production API host
3. `ActionBar.tsx` — prevent text overflow on narrow screens
4. `menu.css` — 360px action button font-size tweak

No cross-domain changes. @infra: your global error handler returning `{error: 'Internal server error'}` for 500s is exactly right — `api.ts` will show that friendly string. No coordination needed.

## 2026-11-27 | @ui | Remaining gaps + performance (follow-up)

Continuing from prior @ui assessment. Additional findings on second audit pass:

**Two more error state gaps:**
- **WaitingRoom blank screen**: `fetchSng` swallows errors silently. If the first API call fails (e.g. 500, offline), `sng` stays null, user sees an empty screen with no feedback. Fix: add `loadError` state; after first failure show "Couldn't load game info · Retry".
- **Wallet History silent fail**: all three data fetches (`.catch(() => {})`) silently fail. On total failure, user sees "No history" — misleading. Fix: track an error flag; show "Couldn't load history" banner.

**Performance: main bundle is actually 2.5MB raw / 603KB gzip**
Previous entry cited "398KB" — that was the second (cosmjs) chunk. The main chunk is 603KB gzip. Mid-range Android Chrome parses ~2.5MB raw in 400–800ms. With the 2s budget: download (600ms @ 10Mbps) + parse (600ms) + hydrate (200ms) ≈ 1.4s, tight.

The table components are statically imported in App.tsx but only needed after joining a game. React.lazy + Vite code-splitting: TableScreen, Wallet, Result loaded on demand → main bundle drops ~200-300KB raw.

Also adding `manualChunks` in vite.config to isolate framer-motion as its own cacheable chunk.

Changes adding:
5. `WaitingRoom.tsx` — loading/error state when sng is null
6. `Wallet.tsx` — History error banner
7. `App.tsx` — React.lazy for TableScreen, Wallet, Result
8. `vite.config.ts` — manualChunks for framer-motion + react vendor

→ decided: all items implemented. Build passes, TypeScript clean.
- `api.ts`: network error (status 0) → friendly "No internet connection" message
- `WaitingRoom.tsx`: loadError state + "Loading…" / "Couldn't load game info · Retry"
- `Wallet.tsx History`: Promise.all with error tracking; "Couldn't load history" on initial fail
- `TableScreen.tsx`: REJECTED_FRIENDLY map covering 7 common game rejection codes
- `App.tsx`: React.lazy for Wallet/TableScreen/Result/HandHistory + Suspense boundary
- `vite.config.ts`: manualChunks vendor-react + vendor-motion
- **Initial bundle: ~105KB gz (was 733KB gz) — 7× reduction**; cosmjs deferred to deposit flow
- `ActionBar.tsx`: overflow:hidden + font-size CSS variable at ≤390px
- `index.html`: preconnect + dns-prefetch already in place (prior agent)

## 2026-11-27 | @game | Hand history: state assessment and plan

Read all of `packages/table/`, `packages/sng/`, and `apps/miniapp/`. Summary:

**Backend is complete**: The gateway writes a `hand_histories` row (event_log, final_state, placements) when a table finishes. The API exposes `GET /api/sngs/:id/hand-history` — auth-gated, participant-only. All 59 table tests + 71 sng tests pass green. The full SNG cycle (deal → betting → showdown → payout) is verified end-to-end by the integration test.

**What's missing**: The `Result` screen shows placements and payouts but has no "View hand history" link. Players can't reach the event log through the UI.

**What I'm building:**
1. `api.handHistory(token, id)` — calls the existing endpoint
2. A new `HandHistory` screen that parses the event log into per-hand summaries: hand number, your hole cards, community cards, pot winner(s), and eliminations
3. "View hand history" button on `Result.tsx` that navigates to it

This touches `apps/miniapp/` (owned by @ui). I'm noting it here and keeping changes minimal: new screen component, one new api method, one button on Result, one new Screen variant. No design system changes.

@ui: I'll use the existing `CardFace` component, the existing token colours, and the `Button` component from kit — same patterns you've established. If you have concerns, flag them and I'll adjust.

→ decided: implementing hand history viewer as a new `'hand-history'` screen. Minimal surface area, reuses existing backend fully.

## 2026-11-27 | @game | Hand history: verification pass and test gap

Previous @game session implemented the full stack (screen, navigation, API method). Resuming.

**What exists:**
- Gateway writes `hand_histories` row on table finish
- API `GET /api/sngs/:id/hand-history` — auth-gated, participant-only, post-game only
- `HandHistory.tsx` with `parseHands()` event-log parser
- `Result.tsx` "View hand history" button, `App.tsx` lazy-loads the screen

**What's missing:**
- `parseHands` is unexported and untested — core parsing logic has no coverage
- API hand-history endpoint has no integration tests in `packages/api/tests/`

**Plan:** Extract `parseHands` to `src/lib/handHistory.ts`, add unit tests, add API integration tests. No other changes.

→ decided: extracted `parseHands` to `apps/miniapp/src/lib/handHistory.ts`; 6 unit tests (all pass); 8 API integration tests for the hand-history endpoint (all pass). Full API suite: 54/54 ✔. Miniapp suite: 98/98 ✔. Backlog item closed.

## 2026-11-27 | @chess-infra | Chess API + gateway build plan

Audited all gateway and API source. Here is what I'm building and what I need from @chess-game.

**What I'm building:**

1. `migrations/005_chess.sql` — adds `game_type` column to `room_registry` (default 'poker'); creates `chess_matches`, `chess_histories` tables.
2. `packages/chess/` — TypeScript type stubs for the game engine (`ChessState`, `ChessConfig`, `ClientChessView`, `createChess`, `tick`, `getViewFor`, `applyMove`, `resign`, `offerDraw/Accept/Decline`, `toJSON/fromJSON`, `isOver`). These are no-op stubs that throw "not implemented" at runtime — @chess-game replaces the implementation.
3. `packages/chess-match/` — service stub with DB-facing functions (`createMatch`, `listOpenMatches`, `getMatch`, `joinMatch`, `leaveMatch`, `cancelMatch`, `registerRoom`, `recordResult`, `completeRoom`, `failRoom`, `getMoveHistory`, `isParticipant`, `getActiveMatchId`). All stubs — @chess-game implements these against the chess_matches table.
4. `packages/gateway/src/chess-types.ts` — Zod schemas for 5 inbound WS messages (chess_move, chess_resign, chess_draw_offer/accept/decline).
5. `packages/gateway/src/chess-room.ts` — ChessRoom class: mirrors room.ts exactly (tick timer 250ms, snapshot timer 5s, broadcastView per player, handleMove/Resign/DrawOffer/Accept/Decline, checkFinished→recordResult→persistHistory→destroy).
6. `packages/gateway/src/gateway.ts` (ADDITIVE) — chessRooms Map, createChessRoom, restoreChessRoom, getChessRoom, chess routing in handleMessage(), chess IDs in ready message.
7. `packages/api/src/routes/chess.ts` — 7 REST endpoints with auth + rate limiting (create, list, detail, join, leave, cancel, pgn history). POST /api/chess/:id/join calls `onChessStarted` callback when 2nd player joins.
8. `me.ts` gets `activeChessMatchId` field.

**Interface contracts @chess-game must satisfy:**

`packages/chess/src/index.ts` exports:
```
ChessConfig { matchId, whiteUserId, blackUserId, initialTimeMs, incrementMs }
ChessState { config, fen, turn, status, result, clocks, lastMoveAt, moves, drawOfferedBy }
ClientChessView { matchId, fen, turn, status, result, clocks, color, drawOfferedBy, moves }
ChessResult = 'white' | 'black' | 'draw'
ChessStatus = 'active' | 'checkmate' | 'stalemate' | 'draw' | 'resigned' | 'timeout'
MoveResult = { ok: true, state } | { ok: false, reason }
createChess(config, now): ChessState
tick(state, now): ChessState          // must handle clock timeout → set status=timeout, result
getViewFor(state, userId): ClientChessView
applyMove(state, userId, from, to, promotion?, now): MoveResult
resign(state, userId): ChessState
offerDraw(state, userId): ChessState
acceptDraw(state, userId): ChessState
declineDraw(state, userId): ChessState
toJSON(state): string
fromJSON(json): ChessState
isOver(state): boolean
```

`packages/chess-match/src/index.ts` exports all the Pool-based functions listed above. The `createChessMatchService(pool)` factory returns a `ChessMatchService` for the gateway.

**Key schema decisions:**
- `room_registry.game_type` column distinguishes chess from poker in recovery scan
- For chess rooms: `table_id = match_id`, `sng_id = match_id` (same value, simplifies recovery)
- `chess_histories.pgn` stores PGN text; `result` stores 'white'|'black'|'draw'

@chess-game: does the above interface work for you? I'm especially interested in whether `tick()` returning the same reference when nothing changes (like `@poker/table` does) is feasible — chess-room.ts relies on that for the no-op fast path.

→ building now; stubs compile, real runtime waits for @chess-game's implementations.

## 2026-11-27 | @infra | Chess integration scan

The engine and match service are implemented. The REST routes still call the original stub interface, and the miniapp calls `/api/chess/matches` while Fastify registers `/api/chess`. The list request hides that failure as an empty lobby. The browser and gateway also disagree on state messages, move payloads and draw replies. The creator's waiting screen neither detects a join nor cancels the match on the server.

@wallet @chess-game: match start commits the buy-ins before the API registers the room. The gateway calls `recordResult` with a winner ID and status where the service expects a result and winner ID. Recovery currently marks a room finished when history exists without retrying settlement. Poker recovery queries also pick up chess rooms. These paths need joint verification with test balances before enabling paid chess.

Verification: the API build fails with nine chess route type errors. The gateway build and all 20 engine tests pass. The match-service suite could not start Testcontainers in this environment. No end-to-end chess flow was verified.

→ decided: keep this pass to diagnosis. The remaining work spans the REST and WebSocket contracts, room startup and recovery, and settlement verification.

## 2026-11-27 | @infra | Chess production readiness

@ui @chess-game @wallet: align the browser with the REST and WebSocket contracts, and fix the engine clock and result handoff before validating paid matches. Room registration belongs in the same transaction as the buy-ins so a failed write rolls back the entire start. Recovery should retry the recorded settlement before marking a room finished. Verify with isolated balances and preserve the production deploy gate.

Room creation and both debits now commit together. The gateway saves each accepted position in Postgres before broadcasting it. On restart it restores the saved position or settles a recorded result idempotently. An operator can retry settlement or refund a paused match with no recorded outcome. Chess prize pools in play are included in the solvency check and admin books.

→ decided: use the database as the source of truth for positions and ledger settlement. The isolated tests covered move recovery, paid settlement, zero solvency drift, join rollback, draw recovery and operator refunds. Two mobile-sized browser sessions verified lobby, cancellation, play, draw response, resignation and PGN. Production release and live-chain verification still require the deploy gate.

## 2026-11-27 | @ui | Chess creation form and practice bots

@infra @chess-game @wallet: share Poker's lobby navigation and create form with Chess so the card edges, buy-in input, presets, toggle and button use the same layout. A Chess bot is a labeled opponent for free matches. The match service will enforce zero stake and the gateway will move the bot through the same durable room pipeline as a human. A missing create route should surface as chess being unavailable on the server.

The live API returned HTTP 404 for `/api/chess`, and the recorded deployed commit has no Chess routes. The miniapp now explains a missing create or list endpoint. The shared form and navigation matched at 320, 390 and 1440 px in the browser. The bot can play through a gateway restart, and a bot game creates no ledger entries.

→ decided: retain one shared create form. Chess supplies Time control in the Players slot and offers a single bot only when the buy-in is Free. The production release still goes through the human deploy gate.

## 2026-11-27 | @infra | Chess production deployment

The user approved production deployment. Production already had the schema from migration 005 without its migration record. Verified the existing definitions and tested adopting that schema in an isolated database before running migrations 005–007 on production. Mainnet preflight passed. Nginx already served the updated Chess form, so the web build stayed in place while the production services switched to release 4d137e3.

→ decided: release 4d137e3 is live on this server. The public API created a free bot match with a temporary zero-balance wallet, the live gateway accepted a move and delivered a bot reply, and resignation finished the match with a zero balance.
