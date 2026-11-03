// Table motion timing, in ms. Every animation reads from here so the whole
// table moves to one rhythm. The server pauses 1 s after a street and 2.5 s
// after a showdown (plus 1 s per run-out street); sequences fit inside those.
export const MS = {
  chip: 300,          // chips from a seat to its bet spot
  sweep: 320,         // bet spots into the pot at the end of a street
  dealFlight: 260,    // a hole card from the deck to a seat
  dealStagger: 70,    // between hole cards (shrinks at full tables)
  dealBudget: 560,    // all hole-card staggers together never exceed this
  boardStagger: 90,   // between flop cards
  runoutStreet: 900,  // between streets of an all-in run-out
  flip: 380,          // a card turning over
  revealStagger: 140, // between players showing their hands
  readPause: 380,     // a beat to read the hands before the pot moves
  award: 620,         // the pot sliding to a winner
  count: 520,         // a number counting to its new value
  float: 1100,        // "+amount" rising over a winner
  clear: 220,         // the old board leaving before a new hand
} as const

/** Ease-out with a soft landing: things arrive, they don't stop. */
export const EASE_OUT = [0.22, 0.61, 0.36, 1] as const
/** Slightly anticipatory ease for things leaving a place. */
export const EASE_IN_OUT = [0.45, 0, 0.2, 1] as const

export const sec = (ms: number) => ms / 1000
