# To do

How games work: a table seats 2–6 and plays until one player is left. A
tournament is a game with a start time: entrants are split into tables of up to
six, each table's winner moves to the next round, the last table is the final.
Places follow bust order; 1 place is paid up to 3 players, 2 up to two tables,
then 3. A player who misses turns sits out (at once if they have no
connection); when everyone else has been away 2 minutes, the last player still
here wins the table.

## At the table
- Leave a live table: sit out and forfeit, with one confirmation
- Pre-actions: check/fold, call, call any, chosen before my turn
- Time bank: extra time once or twice a game
- Show or muck at showdown when not forced to show
- Watch a table without playing
- Sounds for my turn, chips and wins, with a mute switch
- Preflop: decide whether the five empty board slots stay or go

## Tournaments
- At the table: the round and players left, without adding a label row
- Between rounds: the tables still playing, and a way to watch them
- Results: full standings with names and prizes (tables already show theirs)
- Creator can cancel and refund before the start (admin only today)
- Decide who may create real-money games (anyone can today) and whether the house takes a fee (0 today)

## History and fairness
- Hand history: past hands, replay a hand
- Verify a hand: the seed commitment, the revealed seed, and the shuffle replayed
- Deposits in wallet history (withdrawals and games are there)

## Player
- Profile: hands played, wins, results over time
- Leaderboards (weekly, by tournament points)
- Invite to a game with a share link
- Languages beyond English

## Web (Keplr)
- A landscape table for desktop: today it is the phone layout, centred

## Quality
- Check in Telegram on iOS and Android: fullscreen safe areas, the back button, swipe-down blocked mid-hand, 375 × 667 screens, haptics
- Send crashes and failed actions to the server (the app only logs them to the console today)
- Free-table bots filling a table: `sb smoke` checks it now; add it to CI too (it broke without anyone noticing)
- A full 36-player tournament under load as a CI test (`sandbox/scenarios/tournament.ts --players 36`), then 60 players at 10 tables
