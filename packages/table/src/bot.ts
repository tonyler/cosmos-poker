// @ts-ignore - pokersolver has no great types
import pokersolver from 'pokersolver'
import type { ActionType, Card, ClientView, LegalAction } from './types.js'

const { Hand } = pokersolver

/**
 * How a free-table bot plays a hand. It sees only what a player sees (its own
 * cards, the board, the bets) and decides like one: it estimates its chance
 * to win against the players still in, compares that with the price to call,
 * and bets or raises a real amount when it is ahead, sometimes when it isn't.
 *
 * Randomness comes from the caller so the table engine stays deterministic.
 */

export interface BotStyle {
  /** 0 plays only strong hands, 1 plays almost anything. */
  looseness: number
  /** 0 calls and checks, 1 bets and raises. */
  aggression: number
  /** How often it bets with nothing. */
  bluff: number
}

export const BOT_STYLES = {
  rock: { looseness: 0.2, aggression: 0.4, bluff: 0.03 },
  shark: { looseness: 0.45, aggression: 0.75, bluff: 0.12 },
  maniac: { looseness: 0.8, aggression: 0.9, bluff: 0.25 },
  station: { looseness: 0.75, aggression: 0.2, bluff: 0.04 },
} satisfies Record<string, BotStyle>

export interface BotDecision {
  action: ActionType
  amount?: number
  /** How long to wait before acting, like a person thinking. */
  thinkMs: number
}

const RANKS = '23456789TJQKA'
const SUITS = 'cdhs'
const FULL_DECK: Card[] = [...RANKS].flatMap(r => [...SUITS].map(s => r + s))

/** Share of the pot this hand wins against `opponents` random hands. */
export function estimateEquity(hole: Card[], board: Card[], opponents: number, rand: () => number, trials = 200): number {
  if (opponents <= 0) return 1
  const known = new Set([...hole, ...board])
  const rest = FULL_DECK.filter(c => !known.has(c))
  const need = opponents * 2 + (5 - board.length)
  let won = 0
  for (let t = 0; t < trials; t++) {
    // Partial Fisher-Yates: the first `need` cards are a random draw.
    for (let i = 0; i < need; i++) {
      const j = i + Math.floor(rand() * (rest.length - i))
      const tmp = rest[i]!; rest[i] = rest[j]!; rest[j] = tmp
    }
    const runout = [...board, ...rest.slice(opponents * 2, need)]
    const mine = Hand.solve([...hole, ...runout])
    const theirs = Array.from({ length: opponents }, (_, k) => Hand.solve([rest[k * 2]!, rest[k * 2 + 1]!, ...runout]))
    const winners = Hand.winners([mine, ...theirs]) as unknown[]
    if (winners.includes(mine)) won += 1 / winners.length
  }
  return won / trials
}

function legal(view: ClientView, action: ActionType): LegalAction | undefined {
  return view.legalActions.find(a => a.action === action)
}

/** A bet or raise of `chips` new chips, kept inside what the table allows. */
function sized(view: ClientView, chips: number): { action: ActionType; amount?: number } | null {
  const option = legal(view, 'bet') ?? legal(view, 'raise')
  const allin = legal(view, 'allin')
  if (!option) return allin ? { action: 'allin' } : null
  const min = option.minAmount ?? 1
  const max = option.maxAmount ?? min
  const amount = Math.max(min, Math.min(max, Math.round(chips)))
  // Leaving a sliver behind looks like a misclick: go all in instead.
  if (allin && amount >= max * 0.85) return { action: 'allin' }
  return { action: option.action, amount }
}

function passive(view: ClientView): { action: ActionType } {
  return legal(view, 'check') ? { action: 'check' } : { action: 'fold' }
}

export function chooseBotAction(view: ClientView, style: BotStyle, rand: () => number): BotDecision | null {
  if (view.actingUserId !== view.myUserId || view.legalActions.length === 0) return null
  const me = view.players.find(p => p.userId === view.myUserId)
  if (!me) return null

  const opponents = view.players.filter(p => p.userId !== me.userId && (p.status === 'active' || p.status === 'allin')).length
  const bigBlind = view.blindLevel.bigBlind
  const toCall = legal(view, 'call')?.minAmount ?? 0
  const pot = view.potTotal
  const preflop = view.communityCards.length === 0

  const equity = estimateEquity(view.myHoleCards, view.communityCards, opponents, rand)
  // Chance to beat one opponent: 0.5 is an average hand at any table size.
  // Loose players overrate their hands, tight ones underrate them.
  const feel = Math.pow(equity, 1 / Math.max(1, opponents)) + (style.looseness - 0.5) * 0.12
  const potOdds = toCall > 0 ? toCall / (pot + toCall) : 0
  const effectiveStack = me.stack + me.currentBet

  let choice: { action: ActionType; amount?: number } | null

  if (effectiveStack <= bigBlind * 10) {
    // Short stack: all in or out, like a real short stack plays.
    const shove = feel > 0.58 - style.aggression * 0.1 || (toCall > 0 && equity > potOdds + 0.05)
    choice = shove && legal(view, 'allin') ? { action: 'allin' } : passive(view)
  } else if (toCall === 0) {
    const value = feel > 0.62 && rand() < 0.4 + style.aggression * 0.55
    const bluff = feel < 0.45 && rand() < style.bluff * (preflop ? 0.5 : 1)
    if (value || bluff) {
      const fraction = [0.33, 0.5, 0.66, 1][Math.min(3, Math.floor(rand() * 2 + (feel > 0.8 ? 2 : 0)))]!
      choice = sized(view, preflop ? bigBlind * (2 + rand()) : pot * fraction)
    } else {
      choice = { action: 'check' }
    }
  } else {
    // Nobody has raised yet before the flop: open with any decent hand.
    const unopened = preflop && view.currentBet <= bigBlind
    const raiseFor = feel > (unopened ? 0.56 : 0.72) && rand() < 0.25 + style.aggression * 0.6
    const bluffRaise = !preflop && feel < 0.4 && rand() < style.bluff * 0.4
    const margin = 0.04 - style.looseness * 0.08
    if (raiseFor || bluffRaise) {
      // About three times the bet before the flop, about pot-sized after it.
      const target = preflop ? view.currentBet * (2.5 + rand()) : view.currentBet * 2 + pot * (0.5 + rand() * 0.5)
      choice = sized(view, target - me.currentBet)
    } else if (equity >= potOdds + margin || (preflop && toCall <= bigBlind && feel > 0.42)) {
      choice = legal(view, 'call') ? { action: 'call' } : { action: 'allin' }
    } else {
      choice = passive(view)
    }
  }

  if (!choice || !legal(view, choice.action)) choice = passive(view)

  // People act fast on easy spots and stop to think when chips are at stake.
  const stakes = Math.min(1, (toCall + (choice.amount ?? 0)) / Math.max(1, effectiveStack))
  const close = toCall > 0 && Math.abs(equity - potOdds) < 0.08 ? 1 : 0
  let thinkMs = 700 + rand() * 1300 + stakes * 2500 + close * 1500
  if (rand() < 0.05) thinkMs += 2500 + rand() * 2500
  thinkMs = Math.min(thinkMs, view.turnTimeoutMs * 0.4)

  return { ...choice, thinkMs: Math.round(thinkMs) }
}
