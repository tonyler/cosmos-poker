# Design: Midnight Felt

A poker room after midnight, in your pocket: a dark room, one warm light over
the table, real cards, heavy chips. The game should feel like a premium game,
not a dashboard. Bold where you play. Calm and exact where your money is.

These are rules, not suggestions. When a screen breaks one, fix the screen.

## 1. The table is the hero

- The felt fills the screen. Everything else (lobby, wallet, results) is a
  sheet that slides over it, so the player never leaves the room.
- One light source, top centre. It casts a soft vignette on the felt and a
  shadow under every card, chip and seat. Depth comes from light, not borders.
- The table sits in shallow perspective (`perspective: 900px`, felt tilted
  about 8°). Cards and chips stand up from it; the action bar stays flat on
  the glass.

## 2. Colour

- Base: near-black indigo `#0d0b1e`. Felt: deep emerald, lit in the middle,
  falling off to the base colour at the edges.
- One accent per meaning, never mixed:
  - **Violet `#7c3aed`**: your turn, your action, primary buttons.
  - **Gold `#f59e0b` / `#fcd34d`**: money. Pots, payouts, winnings, the prize pool.
  - **Green `#34d399`** and **red `#f87171`**: only for gains and losses.
- No gradients on text. Gradients belong to light: felt, chips, card backs.
- Every colour lives in `apps/miniapp/src/lib/tokens.ts`. No raw hex in components.

## 3. Type

- **Syne 800** for big moments only: "Your turn", "You won", the tournament
  name, the pot. At least 20 px.
- **System sans** (`-apple-system, system-ui, sans-serif`) for every control
  and label, 13–16 px.
- **DM Mono** with `tabular-nums` for every number: stacks, bets, blinds,
  timers, balances. Numbers never shift width while they change.
- Self-host the fonts. The game never waits on Google Fonts, and it works offline.

## 4. Cards and chips are objects

- Cards have a face and a back, so a flip is a real `rotateY` with
  `backface-visibility: hidden`, not a fade.
- Deal: cards fly from the dealer spot to each seat in an arc, 60 ms apart.
- Chips are stacks with an edge, not flat circles. A bet slides chips to the
  pot; a win sweeps the pot to the winner, then the stack counts up.
- The winning hand lifts: the five cards rise and glow gold, the rest dim.

## 5. Motion has a job

- Every animation tells the player something happened. None for decoration.
- Springs, not easing curves (framer-motion `type: 'spring'`). Snappy:
  most moves settle within 250 ms; a win sweep within 600 ms.
- Your turn: the action bar rises and your seat's timer ring starts. The last
  5 seconds pulse red, with one haptic tick per second in Telegram.
- Respect `prefers-reduced-motion`: keep the state change, drop the travel.

## 6. Money is never styled away

Style stops where money starts. On anything that moves ATOM (deposit,
withdraw, buy-in, payout, prize pool):

- The exact amount, in ATOM, in DM Mono, with no animation on the final value.
- One confirm step showing the amount and where it goes. No surprises after it.
- Status in words: `Sent`, `Confirmed`, `Refunded`, never only a colour or an icon.
- A tournament shows its prize pool and payout split before you register.

## 7. Built for a phone in one hand

- Design at 375 × 667 first. Everything you need during a hand is in the
  bottom half of the screen.
- Touch targets are at least 44 × 44 px.
- Respect safe areas: `env(safe-area-inset-*)` on every edge sheet and bar.
- Telegram haptics on deal, your turn, all-in and win.

## 8. Sound (with mute)

- Soft card snaps, chip clacks, one warm chime for a win. No music.
- Muted by default on the web, on in Telegram, and remembered.

## 9. Fast on a cheap Android

- 60 fps during a hand on a mid-range Android in the Telegram WebView.
- Only animate `transform` and `opacity`. No animated `box-shadow` or `filter`.
- 3D is CSS 3D transforms and light, not a WebGL engine: no three.js, no canvas
  for the table.
- Images as SVG or AVIF; card faces drawn in SVG. The first screen loads in
  under 2 s on 4G.

## 10. Words

- Short and in the game's voice: `Fold`, `Call 40`, `All in`, `You won 12.5 ATOM`.
- No taglines, tooltips or helper paragraphs. If a screen needs an explanation,
  the screen is wrong.
