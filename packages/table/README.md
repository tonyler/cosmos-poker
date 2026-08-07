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

If `sha256(seed) === commitment`, the server committed to the deck order before seeing any player actions. Combined with the event log (which is the full dispute record), this gives players a cryptographic basis to verify the game was fair without trusting the server's logs alone.

### What this does not prove

This scheme does not prove the server generated the seed randomly (a malicious server could pre-search for a favorable seed). A VRF or third-party randomness beacon would address that. Not planned — the player pool is small and losses are visible to everyone in the group, which is a stronger social deterrent than cryptography alone.
