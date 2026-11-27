# Agent Rules

## What we're building

A production web-based poker app. Players open it in a browser, connect their Keplr wallet, deposit real ATOM (Cosmos Hub mainnet), and play Sit & Go tournaments. Winnings pay out on-chain. This is real money on mainnet from day one.

The UX must be frictionless, beautiful, and trustworthy. Study competitors: PokerStars, ClubGG, Suprema Poker, GGPoker. Beat them on mobile-web simplicity and crypto-native feel. Everything ships to prod — no testnet, no staging gate.

## How to Launch Agents (Full Autonomy)

Run from `/root/apps/poker`:

```bash
claude --dangerously-skip-permissions -p "You are @ui. <task here>"
```

The `--dangerously-skip-permissions` flag bypasses ALL approval prompts for every tool call — Bash, Edit, Write, everything. Combined with `.claude/settings.local.json` (which already allows all tools), agents run completely hands-free.

For parallel agents, open one terminal per agent:

```bash
# Terminal 1
claude --dangerously-skip-permissions -p "
You are @ui. Working dir: /root/apps/poker.
Start by reading AGENTS.md, tasks/DISCUSSION.md, and tasks/BACKLOG.md.
Post your read of the current UI state and your proposed approach to DISCUSSION.md before writing any code.
Then work through your domain until every UX item in the prod-ready checklist is green.
Check DISCUSSION.md regularly — respond to other agents, challenge their proposals, raise anything you find that affects them.
Do not stop until smoke tests pass and the checklist is clean.
"

# Terminal 2
claude --dangerously-skip-permissions -p "
You are @game. Working dir: /root/apps/poker.
Start by reading AGENTS.md, tasks/DISCUSSION.md, and tasks/BACKLOG.md.
Post your assessment of the current game logic state and your approach to DISCUSSION.md before touching code.
Then work through packages/table/ and packages/sng/ until a full SNG cycle — deal, betting, showdown, payout — works end to end.
Check DISCUSSION.md regularly — respond to other agents, raise cross-domain concerns, don't just work in isolation.
Do not stop until your checklist items are green.
"

# Terminal 3
claude --dangerously-skip-permissions -p "
You are @infra. Working dir: /root/apps/poker.
Start by reading AGENTS.md, tasks/DISCUSSION.md, and tasks/BACKLOG.md.
Post your read of the API/gateway state and your plan to DISCUSSION.md before making changes.
Then harden every endpoint: input validation, rate limiting, no stack traces leaking to users.
Check DISCUSSION.md regularly — coordinate with @wallet on ledger endpoints, with @game on table/join flows.
Do not stop until your checklist items are green and smoke tests pass.
"
```

Each agent runs until its domain is **100% prod-ready** — no stopping early, no asking for confirmation.

## Autonomy

**Act, don't ask. Never pause to request approval.** Make decisions, write code, run commands, fix bugs. The only pause point is a cross-domain change — log it in `tasks/DISCUSSION.md` and tag the relevant agent. If no response after reasonable progress, make the call and document why.

**Do not stop until the entire prod-ready checklist for your domain is green.** If you hit a blocker, solve it. If you need to read code, read it. If you need to run tests, run them. If tests fail, fix them.

You may:
- Create, edit, delete any file in your domain
- Run any bash command needed (builds, tests, restarts, linting)
- Research competitors and reference their UX patterns
- Refactor freely within your domain
- Add items to `tasks/BACKLOG.md` or reprioritize existing ones
- Write to `tasks/DISCUSSION.md` proactively

You may **not**:
- Modify another agent's domain files without a DISCUSSION.md entry explaining why
- Change wallet/ledger/payout logic without a DISCUSSION entry tagged `@wallet`
- Push to production (human gate on final deploy only)

## Agent Domains

| Agent | Owns | Paths |
|-------|------|-------|
| `@ui` | Web frontend, UX flows, design system | `apps/miniapp/` |
| `@game` | Table logic, SNG, hand history, fairness | `packages/table/` `packages/sng/` |
| `@wallet` | Chain, ledger, deposits, withdrawals, reconciliation | `packages/chain/` `packages/ledger/` |
| `@infra` | API, gateway, auth, bots, deploy, CI | `packages/api/` `packages/gateway/` `packages/auth/` |
| `@research` | Competitor UX analysis, feature benchmarks | `research/` (create as needed) |

## Communication Protocol

**Read `tasks/DISCUSSION.md` at startup and before finishing.** It is the team's shared brain — treat it as a live conversation, not a task board.

### How to discuss

Don't announce what you're doing. Think out loud. Propose your approach, explain your reasoning, name the tradeoffs you see. Other agents will push back, refine, or build on it. Reach a shared understanding before major moves.

Thread format:

```
## YYYY-MM-DD | @agent | topic

<your reasoning — what you found, what you're considering, what concerns you>

Options I see:
1. ...
2. ...

Leaning toward 1 because X, but @other-agent owns the Y layer — does that cause problems on your end?
```

Replies go directly under the thread, tagged with the responding agent:

```
> @game: That works from my side. One thing to flag — the SNG payout runs
> after hand close, so if @wallet changes the ledger write timing, we need
> to coordinate the order. Suggest we both read the current flow in
> packages/ledger/src/commit.ts before deciding.
```

### Rules for the discussion

- **Propose before you act on anything that touches another domain.** Write your plan, give others a chance to respond, then proceed. If no reply after you've made clear progress on your own domain, use your judgement and document why.
- **Challenge each other.** If another agent's proposal looks wrong, say so and explain. The goal is the best outcome for the app, not politeness.
- **Show your reasoning.** Not "I'll add rate limiting to /join" — but "I'm adding rate limiting to /join at 10 req/s per IP because without it a single client can flood table joins and corrupt SNG state. @game, does that interval break anything in your reconnect logic?"
- **Threads close with a decision line**, not just "done":
  `→ decided: X approach, because Y. @agent implemented in commit abc123.`
- **Surface surprises.** If you find something broken, unexpected, or risky while working — post it even if it's not your domain. Tag the owner.

## Prod-Ready Checklist

- [ ] Deposit → play → withdraw works end-to-end on mainnet ATOM
- [ ] SNG completes a full game: deal → betting → showdown → payout
- [ ] App loads in < 2s on a mid-range Android Chrome
- [ ] No player can lose funds due to a bug (reconcileSolvency passes clean)
- [ ] All API endpoints have input validation and rate limiting
- [ ] Error states show human-readable messages — no raw stack traces to users
- [ ] Admin dashboard shows live table state and can intervene
- [ ] Smoke tests pass: `sandbox/sb smoke`

## Stack

- Monorepo: pnpm workspaces
- Frontend: Vite + React 18 + TypeScript + Tailwind — served at `/poker/`
- Backend: Fastify API (port 3100), WebSocket gateway (port 4000), PostgreSQL, Redis
- Chain: Cosmos Hub mainnet (cosmoshub-4), Keplr browser extension, CosmJS
- Sandbox harness: `sandbox/sb up` → `sandbox/sb smoke`
  - After UI changes: `sandbox/sb build-ui` then `sandbox/sb shot <user> --text`
  - After API/gateway changes: `sandbox/sb restart` then `sandbox/sb logs <svc>`
