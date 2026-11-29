# Contributor Guide

This guide is for anyone working on the codebase, human or AI coding assistant.

## What we're building

A web poker app on Cosmos Hub. Players connect a Keplr wallet, deposit ATOM, play Sit & Go tournaments, and withdraw winnings on-chain.

The goal is a fast, clear, trustworthy mobile-web experience. Because the app moves real funds, correctness and safety come before speed.

## Ground rules

- **Develop locally first.** Use the sandbox (`sandbox/sb up`) with `CHAIN_ENABLED=false` for day-to-day work. Test chain flows with small amounts before any release.
- **Keep reviews in the loop.** Every change goes through a pull request and review. Deploys to production are done by a maintainer.
- **Never weaken safety checks** in the ledger, deposit, withdrawal or payout code without a reviewed design note.
- **No secrets in the repo.** Mnemonics, tokens and keys live in `.env`, which is gitignored.
- **AI coding assistants** run with normal permission prompts and follow the same review process.

## Code ownership

| Area | Owns | Paths |
|-------|------|-------|
| UI | Web frontend, UX flows, design system | `apps/miniapp/` |
| Game | Table logic, Sit & Go, hand history, fairness | `packages/table/` `packages/sng/` |
| Wallet | Chain, ledger, deposits, withdrawals, reconciliation | `packages/chain/` `packages/ledger/` |
| Infra | API, gateway, auth, bots, deploy, CI | `packages/api/` `packages/gateway/` `packages/auth/` |

Changes that cross areas need a short design note in the pull request explaining the impact on each area. Any change to wallet, ledger or payout logic needs a review from the Wallet owner.

## Working on a change

1. Read the relevant package and its tests first.
2. Describe your approach in the pull request: what you found, the options, the trade-offs, and why you chose one.
3. Keep changes small and focused.
4. Add or update tests with every behavior change.
5. Run the checks below before asking for review.

```bash
pnpm install
sandbox/sb up
sandbox/sb smoke        # smoke tests
pnpm e2e                # end-to-end tests
pnpm typecheck:scripts
```

After UI changes: `sandbox/sb build-ui`, then `sandbox/sb shot <user> --text`.
After API or gateway changes: `sandbox/sb restart`, then `sandbox/sb logs <svc>`.

## Release checklist

- [ ] Deposit, play and withdraw work end to end
- [ ] A Sit & Go completes a full game: deal, betting, showdown, payout
- [ ] App loads in under 2 seconds on a mid-range Android phone
- [ ] `reconcileSolvency` passes clean: ledger total matches the on-chain balance
- [ ] Every API endpoint has input validation and rate limiting
- [ ] Errors show readable messages, never stack traces
- [ ] The admin dashboard shows live table state and can intervene
- [ ] Smoke tests pass: `sandbox/sb smoke`

## Stack

- Monorepo: pnpm workspaces
- Frontend: Vite, React 18, TypeScript, served at `/poker/`
- Backend: Fastify API, WebSocket gateway, PostgreSQL, Redis
- Chain: Cosmos Hub (`cosmoshub-4`), Keplr, CosmJS
- Sandbox: `sandbox/sb up`, then `sandbox/sb smoke`
