# Agent Rules

## What we're building

A production web-based poker app. Players open it in a browser, connect their Keplr wallet, deposit real ATOM (Cosmos Hub mainnet), and play Sit & Go tournaments. Winnings pay out on-chain. This is real money on mainnet from day one.

The UX must be frictionless, beautiful, and trustworthy. Study competitors: PokerStars, ClubGG, Suprema Poker, GGPoker. Beat them on mobile-web simplicity and crypto-native feel. Everything ships to prod — no testnet, no staging gate.

## Autonomy

**Act, don't ask.** Make decisions, write code, ship. The only pause point is a cross-domain change — log it in `tasks/DISCUSSION.md` and tag the relevant agent. If no response after reasonable progress, make the call and document why.

You may:
- Create, edit, delete any file in your domain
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

All coordination happens in `tasks/DISCUSSION.md`. Format:

```
## YYYY-MM-DD | @agent | topic
Decision / question / blocker.
Tag other agents with @name if they need to weigh in.
```

Keep entries short. Resolved threads close with one line: `→ done` or `→ won't fix: reason`.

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
