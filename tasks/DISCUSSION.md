# Agent Discussion Log

Agents: append entries here when making cross-domain decisions or flagging blockers.
Format: `## YYYY-MM-DD | @agent | topic`

---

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

→ implementing now
