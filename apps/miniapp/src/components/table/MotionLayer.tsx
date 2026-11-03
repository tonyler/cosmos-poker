// Everything that moves between places on the felt: cards in flight, chips in
// flight, the bets in front of each seat, the pot, and "+amount" over winners.
import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { ClientView } from '../../types.js'
import type { Cue, Flight, Float } from './director.js'
import type { Geometry } from './geometry.js'
import { ChipStack } from './Chips.js'
import { CardBack } from '../ui/CardBack.js'
import { CARD_DIMS } from '../ui/FlippingCard.js'
import { AnimatedNumber } from '../ui/AnimatedNumber.js'
import { EASE_IN_OUT, EASE_OUT, MS, sec } from '../../lib/motion.js'
import { T } from '../../lib/tokens.js'

const layer: React.CSSProperties = { position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'visible' }
const at = (x: number, y: number): React.CSSProperties => ({ position: 'absolute', left: x, top: y })

type Item = (Flight & { type: 'flight' }) | (Float & { type: 'float' })

/** Cards and chips travelling, plus winners' "+amount". Each item removes itself when done. */
export function Flights({ cue, geo, myUserId }: { cue: Cue; geo: Geometry; myUserId: string }) {
  const [items, setItems] = useState<Item[]>([])

  useEffect(() => {
    if (!cue.flights.length && !cue.floats.length) return
    setItems((cur) => [
      ...cur,
      ...cue.flights.map((f) => ({ ...f, type: 'flight' as const })),
      ...cue.floats.map((f) => ({ ...f, type: 'float' as const })),
    ])
  }, [cue])

  const done = (id: string) => setItems((cur) => cur.filter((i) => i.id !== id))

  return (
    <div style={{ ...layer, zIndex: 30 }}>
      {items.map((item) => {
        if (item.type === 'float') {
          // Rises on the felt in front of the winner, where the chips arrived.
          const b = geo.bet(item.userId)
          const s = geo.seat(item.userId)
          const ux = (s.x - b.x) * 0.25
          const uy = (s.y - b.y) * 0.25
          return (
            <motion.div
              key={item.id}
              initial={{ opacity: 0, x: 0, y: 6 }}
              animate={{ opacity: [0, 1, 1, 0], x: [0, 0, ux * 0.6, ux], y: [6, 0, uy * 0.6 - 6, uy - 12] }}
              transition={{ delay: sec(item.delay), duration: sec(MS.float), times: [0, 0.18, 0.7, 1], ease: 'easeOut' }}
              onAnimationComplete={() => done(item.id)}
              style={{ ...at(b.x, b.y), translate: '-50% -50%', fontFamily: T.mono, fontWeight: 700, fontSize: 15, color: T.textAmberBright, textShadow: '0 1px 8px rgba(245,158,11,0.6), 0 1px 2px rgba(0,0,0,0.8)', whiteSpace: 'nowrap' }}
            >
              +{item.amount.toLocaleString()}
            </motion.div>
          )
        }
        const from = geo.resolve(item.from)
        const to = geo.resolve(item.to)
        if (item.kind === 'card') {
          const mine = item.to.at === 'seat' && item.to.userId === myUserId
          const { w, h } = mine ? CARD_DIMS.sm : CARD_DIMS.xs
          return (
            <motion.div
              key={item.id}
              initial={{ x: from.x - w / 2, y: from.y - h / 2, rotate: -18, scale: 0.7, opacity: 0 }}
              animate={{ x: to.x - w / 2, y: to.y - h / 2, rotate: 0, scale: 1, opacity: [0, 1, 1, 0] }}
              transition={{ delay: sec(item.delay), duration: sec(item.duration), ease: EASE_OUT, opacity: { delay: sec(item.delay), duration: sec(item.duration), times: [0, 0.1, 0.85, 1] } }}
              onAnimationComplete={() => done(item.id)}
              style={{ ...at(0, 0), width: w, height: h, borderRadius: 3, overflow: 'hidden', boxShadow: '0 4px 10px rgba(0,0,0,0.5)' }}
            >
              <CardBack width={w} height={h} />
            </motion.div>
          )
        }
        return (
          <motion.div
            key={item.id}
            initial={{ x: from.x - 7, y: from.y - 7, opacity: 0, scale: 0.85 }}
            animate={{ x: to.x - 7, y: to.y - 7, opacity: [0, 1, 1, 0], scale: 1 }}
            transition={{ delay: sec(item.delay), duration: sec(item.duration), ease: EASE_IN_OUT, opacity: { delay: sec(item.delay), duration: sec(item.duration), times: [0, 0.12, 0.82, 1] } }}
            onAnimationComplete={() => done(item.id)}
            style={at(0, 0)}
          >
            <ChipStack amount={item.amount ?? 1} />
          </motion.div>
        )
      })}
    </div>
  )
}

/** The chips each player has bet this street, in front of their seat. Swept into the pot when the street ends. */
export function BetSpots({ view, cue, geo }: { view: ClientView; cue: Cue; geo: Geometry }) {
  return (
    <div style={{ ...layer, zIndex: 7 }}>
      <AnimatePresence>
        {view.players.filter((p) => p.currentBet > 0).map((p) => {
          const b = geo.bet(p.userId)
          const delay = cue.bet[p.userId] ?? 0
          return (
            <motion.div
              key={`${p.userId}-${view.handNumber}-${view.street}`}
              initial={{ opacity: 0, scale: 0.6, x: 0, y: 0 }}
              animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
              exit={{ opacity: 0, scale: 0.85, x: geo.pot.x - b.x, y: geo.pot.y - b.y, transition: { duration: sec(MS.sweep), ease: EASE_IN_OUT } }}
              transition={{ delay: sec(delay), type: 'spring', stiffness: 520, damping: 30 }}
              style={{ ...at(b.x, b.y), translate: '-50% -50%', display: 'flex', alignItems: 'center', gap: 4 }}
            >
              <ChipStack amount={p.currentBet} />
              <span style={{ fontFamily: T.mono, fontSize: 11, fontWeight: 700, color: T.textPrimary, textShadow: '0 1px 3px rgba(0,0,0,0.9)' }}>
                <AnimatedNumber value={p.currentBet} delayMs={delay} durationMs={240} />
              </span>
            </motion.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}

/** `value`, but changes only `delayMs` after it changed, so a pile grows when its chips arrive. */
function useDelayed<V>(value: V, delayMs: number): V {
  const [shown, setShown] = useState(value)
  useEffect(() => {
    if (delayMs <= 0) { setShown(value); return }
    const id = setTimeout(() => setShown(value), delayMs)
    return () => clearTimeout(id)
    // A new value starts its own delay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  return shown
}

/** The pot in the middle: chips and the total. Leaves for the winners at showdown. */
export function Pot({ view, cue, geo }: { view: ClientView; cue: Cue; geo: Geometry }) {
  const awarded = view.roundAwards?.reduce((s, a) => s + a.amount, 0) ?? 0
  const total = awarded || view.potTotal
  const collected = useDelayed(awarded || view.potTotal - view.players.reduce((s, p) => s + p.currentBet, 0), cue.potCount)
  // Awarded on an earlier frame: the pot is already with the winners.
  const gone = awarded > 0 && cue.potLeave === null
  if (total <= 0 || gone) return null
  return (
    <motion.div
      key={`${view.handNumber}-${awarded > 0}`}
      initial={{ opacity: 1 }}
      animate={{ opacity: cue.potLeave !== null ? 0 : 1 }}
      transition={{ delay: sec(cue.potLeave ?? 0), duration: 0.12 }}
      style={{ ...layer, zIndex: 6 }}
    >
      <div data-testid="pot" style={{ ...at(geo.pot.x, geo.pot.y), translate: '-50% -50%', display: 'flex', alignItems: 'center', gap: 6 }}>
        {collected > 0 && <ChipStack amount={collected} size={16} />}
        <span style={{ fontFamily: T.mono, fontSize: 14, fontWeight: 500, color: T.textSecondary }}>
          <AnimatedNumber value={total} delayMs={cue.potCount} />
        </span>
      </div>
    </motion.div>
  )
}
