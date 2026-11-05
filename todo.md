# To do: app features

A tournament is a game with a start time: entrants are split into tables of
up to six, each table's winner moves to the next round, the last table is the
final. Places follow bust order; 1 place is paid up to 3 players, 2 up to two
tables, then 3.

## Tournaments
- One present player against sitting-out players only wins the blinds each hand, so that table (and the whole round) can take many minutes. Options: end the table when at most one player is present, or speed up blinds for tournament tables
- Before registering: prize pool and payout split
- At the table: that it's a tournament (round, players left)
- Between rounds: the tables still playing, with a way to watch them
- Results: full standings with payouts, not only my place
- Organizers: cancel and refund before the start; decide who may create real-money tournaments (anyone can today) and whether the house takes a fee (0 today)
- A full 36-player tournament under load runs in the sandbox (`sandbox/scenarios/tournament.ts --players 36`); make it a CI test

## Tables (Sit & Go and free tables)
- Payout split and blind speed per table (one template for all today)
- Time bank and pre-actions (fold / check / call in advance)
- Show or muck at showdown
- Watch a table without playing
- Sounds, with a mute setting

## History and fairness
- Hand history: past hands, replay a hand
- Verify a hand: show the seed commitment and the revealed seed, and replay the shuffle
- Deposits are missing from wallet history

## Player
- Profile: hands played, wins, results over time
- Leaderboards (weekly, by tournament points)
- Invite to a table or tournament with a share link
- Languages beyond English

## Quality
- Test in the Telegram app on iOS and Android: safe areas, small screens (375 × 667), haptics
- A full 60-player tournament under load (10 tables at once)
- Turn the sandbox tournament run into a scenario in `sandbox/scenarios/` and a CI test
- Error reporting from the miniapp (crashes, failed actions)
