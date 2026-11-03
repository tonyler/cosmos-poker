# To do: app features

Found by running real tournaments in the sandbox (8 players, 4 per table,
top-3 payout, one no-show; and again with only 3 check-ins).

## Tournaments: bugs (fix first)
- Wrong places and payouts: players knocked out in a heat are ranked by registration time, not by how far they got. With 2 finalists and 3 paid places, 3rd-place money went to a heat loser who simply registered first
- A first heat with one table never finishes: its winner "advances" to a final of one, the event goes to needs_review, the prize pool is frozen and the winner waits on "You advanced!" forever. One table should be the final
- Wallet history counts every heat as another paid game ("Won −1 ATOM" per heat), so a tournament winner looks like they lost money
- Payout validation checks the final table's size, not how many players can actually reach it (table winners only)
- Seat draw uses a biased shuffle (`sort` with a random comparator); use Fisher-Yates

## Tournaments: decide the format
- Heats today: each table plays to one winner, winners start fresh tables with new stacks and blinds. A second, complete engine for a classic tournament (rebalancing, merging tables, chips carry over, places by bust order) exists but is never called (`packages/tournament`, gateway tournament rooms). Adopt it or delete it

## Tournaments: missing for players
- Before registering: prize pool, payout split, blind levels, starting stack, and the format in one line ("table winners advance")
- During check-in: a countdown, and checked-in count next to registered count
- Reminders from the bot: check-in open, 1 minute left, you've been seated, you advanced
- At the table: that it's a tournament (heat, players left, what advancing means)
- Between heats: standings and the tables still playing, with a way to watch them
- Results: full standings with payouts, not only my place
- Breaks between heats (supported by the engine, no UI)

## Tournaments: missing for organizers
- Choose payout split, blind speed and how many advance per table (only "per table" today)
- Cancel and refund before the start
- Decide who may create real-money tournaments (anyone can today) and whether the house takes a fee (0 today)
- Late registration or re-entry: yes or no

## Tables (Sit & Go and free tables)
- Players can't create tables in production: creating a table is admin-only once `ADMIN_TELEGRAM_ID` is set, but the Create tab offers it to everyone
- Payout split and blind speed per table (one template for all today)
- Time bank, sit out, and pre-actions (fold / check / call in advance)
- Show or muck at showdown
- Watch a table without playing
- Sounds, with a mute setting

## History and fairness
- Hand history: past hands, replay a hand
- Verify a hand: show the seed commitment and the revealed seed, and replay the shuffle
- Deposits are missing from wallet history; tournament entries need their own label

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
