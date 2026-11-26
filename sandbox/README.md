# sandbox/: run and test the whole app without Docker or a real wallet

A self-contained harness that boots the real stack (Postgres, Redis, migrations,
gateway, API, free-table bots, and the built web app) on one machine. It also
gives every test user a fake wallet, so you can open the app as any of them in
a browser or a headless Playwright script.

It exists so an agent (Claude, working from a chat UI) can change the code, then
run the app and check the result itself: screenshots, API calls, logs, and
multi-player games.

## Quick start

```bash
sandbox/sb up          # first run: initdb, migrate, build UI, start services (~15s)
sandbox/sb smoke       # health + login + WebSocket + browser render
sandbox/sb shot alice --text          # screenshot the app as Alice, print screen text
sandbox/sb down
```

Open `http://localhost:8088/` for the launcher (pick a user).

## What runs where

| Piece | Port | Notes |
|---|---|---|
| front door (`server.ts`) | 8088 | serves built miniapp at `/poker/`, proxies `/poker/api` + `/poker/health` → API, `/poker/ws` → gateway. Same layout as prod nginx |
| API (`packages/api`) | 3100 | real code via tsx |
| gateway (`packages/gateway`) | 4100 ws, 4101 mgmt | real code via tsx |
| free bots (`scripts/free-bots.ts`) | – | join free tables created with "Add bots" once a player waits, and play real poker (`packages/table/src/bot.ts`); `sb run sandbox/scenarios/free-bots.ts` checks it |
| Postgres 16 (native) | 5544 | data in `sandbox/.data/pg`, trust auth |
| Redis (native) | 6390 | data in `sandbox/.data/redis` |

All ports and settings are in `env.sandbox`. Put overrides (for example
`FREE_PLAY=true` or `TURN_TIMEOUT_MS=5000`) in `sandbox/env.local`, which is
gitignored. Runtime state (DB, logs, UI build, screenshots, cached tokens) is
in `sandbox/.data/`, also gitignored.

## How the fake wallet login works

- Each fake user (`alice`, `bob`, `carol`, … in `lib/users.ts`, or any numeric
  id) has a fixed wallet key (`lib/wallet.ts`), so a name is the same cosmos1…
  address every run (`sb address alice`).
- Sign-in is the real flow: the API hands out a challenge, the fake wallet
  signs it the way Keplr's `signArbitrary` does, and `/api/session/wallet`
  checks the signature. No app code is bypassed or patched.
- `/sandbox/login?as=alice[&start=<sngId>]` signs in, saves the session where
  the web app keeps it, and opens `/poker/` (with `?game=<sngId>`).
- The miniapp is built with `vite build --mode sandbox`. That makes it a
  production build (no DEV mocks) whose API and WS URLs point at the front door.
  **After UI edits, run `sb build-ui`.**
- After API, gateway, or bot edits, run `sb restart` (or `sb restart api`).
  Services don't hot-reload, so a running game is never restarted under you.

## Commands

```text
sb up [--build]          start everything (idempotent; --build rebuilds UI)
sb down                  stop everything, keep data
sb restart [svc…]        gateway | api | bots | web (default: all four)
sb status
sb logs [svc] [-n N] [-f]
sb build-ui
sb migrate               run migrations
sb reset                 wipe sandbox/.data and start fresh
sb smoke                 end-to-end check, exits non-zero on failure
sb shot <user> [--click text]… [--wait ms] [--start sngId] [--out f.png] [--full] [--wide] [--text]
sb login-url <user> [sngId]
sb token <user>          session token (creates the user on first login, with a 0 balance; `sb credit` funds them)
sb api <user> <METHOD> <path> [json]     e.g. sb api alice POST /api/sngs '{"buyInAtom":"1","maxPlayers":2}'
sb credit <user> <atom>  balanced admin credit via scripts/credit.ts
sb psql [args] / sb redis [args]
sb test [--all]          CI checks (build + table + miniapp unit tests); --all adds every
                         database suite, admin and e2e against the sandbox's servers
sb run <file.ts> [args]  run a script with the sandbox env, e.g. a scenario
```

## Scripted scenarios

`lib/browser.ts` exposes `launch()`, `openAs(browser, user)` (a 390×844 phone
viewport with console and HTTP errors collected), `shot()` and `screenText()`.
`lib/api.ts` exposes `api(user, method, path, body)` and `token(user)`.

`scenarios/heads-up.ts` is a worked example: two fresh users sit a 1 ATOM
heads-up game and check/call through a hand in two browsers, with screenshots.

```bash
sandbox/sb run sandbox/scenarios/heads-up.ts --buyin 1 --actions 12
```

`scenarios/tournament.ts` plays a whole tournament: fresh players register, it
starts on time, everyone shoves over the WebSocket, and it prints the places
and payouts with waiting-room screenshots (about a minute with `--start 40`).

```bash
sandbox/sb run sandbox/scenarios/tournament.ts --players 7 --start 40
sandbox/sb run sandbox/scenarios/tournament.ts --players 9 --absent 5   # no-shows sit out
```

`scenarios/rejoin.ts` closes the real app on the player's turn and opens it
again a few seconds later, at a Sit & Go table, in a tournament, and between
tournament rounds. It checks the player is back in the same hand, not sat out,
and can act (exits non-zero on a failed check).

```bash
sandbox/sb run sandbox/scenarios/rejoin.ts --away 5
```

`scenarios/soak.ts` is the stress test: many players join and create free and
paid Sit & Gos and two tournaments, play random actions, drop their connection
at random, and the gateway and API are each restarted mid-game. Then every
game plays out and it checks the money (the ledger sums to zero, no negative
balance, every game paid its pool exactly), that nothing is stuck, nobody
played two tables at once, and no errors were logged.

```bash
sandbox/sb run sandbox/scenarios/soak.ts --players 120 --minutes 4   # ~6 min
```

`scenarios/admin.ts` breaks live games for real (stops the gateway and
corrupts a table's saved state) and fixes them on the admin page: it restarts
a paused Sit & Go and refunds a paused tournament. The sandbox's admin page is
http://localhost:8088/poker/api/admin with the `ADMIN_TOKEN` in `env.sandbox`.

```bash
sandbox/sb run sandbox/scenarios/admin.ts
```

`scenarios/keplr.ts` is the web app with a stand-in for
Keplr that signs with a real key: connect, deposit, a table shared with
other players, withdrawals locked to the wallet, a reload keeping the
session, and a Keplr account switch signing out. Open the web app yourself at
http://localhost:8088/poker/ (with Keplr installed in that browser).

```bash
sandbox/sb run sandbox/scenarios/keplr.ts
```

Action buttons have `data-testid="action-<fold|check|call|bet|raise>"`. Fold
needs two taps (the second one confirms).

## Known limits

- No outbound internet from the agent's container: Google Fonts and robohash
  avatars don't load, so screenshots use fallback fonts. Those failures are
  filtered out of the reported browser errors.
- Chain services (deposit watcher, withdrawals) are off. Use `sb credit` to fund users.
- Wallet sign-in is rate-limited to 10 a minute per address.
- Database suites use Docker by default; `sb test --all` (or `TEST_PG_URL` /
  `TEST_REDIS_URL`, see `scripts/test-stack.ts`) runs them without it.
- Chips and blinds come from the default template in `migrations/001_schema.sql`
  (the same as production): 1500 chips, 10/20 blinds, 3-minute levels.
