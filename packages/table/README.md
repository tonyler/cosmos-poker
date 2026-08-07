# @poker/table

Pure poker table state machine. No I/O, no network, no database.

## Library choice

Uses **pokersolver** for hand evaluation. Chose pokersolver over poker-ts because it is the de-facto standard hand evaluator in JS/TS, has no game-engine opinions, and handles 2–7-card hands with a clean `winners()` API — leaving pot management and the betting FSM to this package.

## Provably-fair shuffle

Each hand uses a commit-reveal scheme so players can verify the deal was not chosen after seeing their actions:

1. **Before the hand**: the server generates a random 32-byte seed and publishes `sha256(seed)` in the `hand_start` event. At this point the server is committed — it cannot change the deal without changing the commitment.

2. **During the hand**: the seed drives the Fisher-Yakes shuffle via a deterministic sha256 counter-mode CSPRNG (see `deck.ts`). The seed itself is never sent to clients.

3. **At showdown**: the actual seed is published in the `seed_reveal` event. Any player can now:
   - Verify `sha256(seed) === seedCommitment` from `hand_start`
   - Re-run the shuffle with the seed and confirm the `cards_dealt` events match

### Verifying a hand

```ts
import { verifyDeal } from '@poker/table'

const result = verifyDeal(handEvents)  // events from hand_start to seed_reveal
if (!result.ok) throw new Error(result.reason)
```

Or via CLI (for player dispute resolution):
```sh
node --import tsx/esm src/verify-deal.ts hand-123-events.json
```

### What this proves

If `sha256(seed) === commitment`, the server committed to the deck order **before the hand began** and could not have changed the deal after seeing player actions. The seed is revealed at hand-end regardless of how the hand ended (showdown or all-but-one folded), so every hand is verifiable.

### What this does not prove

The server still chooses the seed unilaterally. A motivated operator could grind candidate seeds before committing — repeatedly generating seeds, checking which deals are favourable, and publishing the commitment for a chosen seed. Defending against this requires player-contributed entropy: each player submits a seed, the final seed is `hash(server_seed || player1_seed || ... || playerN_seed)`. Not implemented. For a small group game where the operator is a known participant and all losses are visible in the chat, the social deterrent is a stronger constraint than the cryptography. The scheme here prevents the server from *reacting to actions during a hand*; it does not prevent the server from *selecting a favourable pre-committed deal*.
