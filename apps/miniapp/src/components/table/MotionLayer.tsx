// Everything that moves between places on the felt: arced card deals, arced chip
// flights (bets + pot-to-winner cascade), bet spots, pot, and "+amount" over winners.
// Only animates transform and opacity; respects prefers-reduced-motion.
import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import type { ClientView } from '../../types.js'
import type { Cue, Flight, Float } from './director.js'
import type { Geometry } from './geometry.js'
import { ChipStack } from './Chips.js'
import { CARD_DIMS, CardBack } from '../ui/Card.js'
import { AnimatedNumber } from '../ui/AnimatedNumber.js'
import { EASE_IN_OUT, EASE_OUT, MS, sec } from '../../lib/motion.js'
import { T } from '../../lib/tokens.js'

const layer: React.CSSProperties = { position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'visible' }
const at = (x: number, y: number): React.CSSProperties => ({ position: 'absolute', left: x, top: y })

type Item = (Flight & { type: 'flight' }) | (Float & { type: 'float' })

/** Midpoint lifted along a smooth arc between two felt coordinates. */
function arcMid(x0: number, y0: number, x1: number, y1: number, lift: number): { mx: number; my: number } {
  const mx = (x0 + x1) / 2
  const my = (y0 + y1) / 2
  const dx = x1 - x0
  const dy = y1 - y0
  // Lift slightly upward and curve subtly outward for horizontal throws
  const curveX = Math.abs(dy) > Math.abs(dx) ? (dx >= 0 ? 1 : -1) * Math.min(14, lift * 0.45) : 0
  return { mx: mx + curveX, my: my - lift }
}

/** Cards and chips travelling in arcs, plus winners' "+amount". Respects prefers-reduced-motion. */
export function Flights({ cue, geo, myUserId }: { cue: Cue; geo: Geometry; myUserId: string }) {
  const [items, setItems] = useState<Item[]>([])
  const reduce = useReducedMotion()

  useEffect(() => {
    if (!cue.flights.length && !cue.floats.length) return
    setItems((cur) => [
      ...cur,
      ...(reduce ? [] : cue.flights.map((f) => ({ ...f, type: 'flight' as const }))),
      ...cue.floats.map((f) => ({ ...f, type: 'float' as const })),
    ])
  }, [cue, reduce])

  const done = (id: string) => setItems((cur) => cur.filter((i) => i.id !== id))

  return (
    <div style={{ ...layer, zIndex: 30 }}>
      {items.map((item) => {
        if (item.type === 'float') {
          const s = geo.seat(item.userId)
          return (
            <motion.div
              key={item.id}
              initial={{ opacity: 0, y: reduce ? 0 : 4 }}
              animate={reduce
                ? { opacity: [0, 1, 1, 0] }
                : { opacity: [0, 1, 1, 0], y: [4, -6, -22, -34] }}
              transition={{ delay: sec(reduce ? 0 : item.delay), duration: sec(MS.float), times: [0, 0.18, 0.7, 1], ease: 'easeOut' }}
              onAnimationComplete={() => done(item.id)}
              style={{
                ...at(s.x, Math.max(14, s.y - 24)),
                translate: '-50% -50%',
                zIndex: 40,
                fontFamily: T.mono,
                fontVariantNumeric: 'tabular-nums',
                fontWeight: 700,
                fontSize: 16,
                color: T.textAmberBright,
                textShadow: '0 2px 10px rgba(245,158,11,0.65), 0 1px 2px rgba(0,0,0,0.9)',
                whiteSpace: 'nowrap',
              }}
            >
              +{item.amount.toLocaleString()}
            </motion.div>
          )
        }

        const from = geo.resolve(item.from)
        const to = geo.resolve(item.to)

        // Card deal arc from deck to seat
        if (item.kind === 'card') {
          const mine = item.to.at === 'seat' && item.to.userId === myUserId
          const { w, h } = mine ? CARD_DIMS.md : CARD_DIMS.xs
          const x0 = from.x - w / 2
          const y0 = from.y - h / 2
          const x1 = to.x - w / 2
          const y1 = to.y - h / 2
          const { mx, my } = arcMid(x0, y0, x1, y1, mine ? 22 : 16)
          return (
            <motion.div
              key={item.id}
              initial={{ x: x0, y: y0, rotate: -22, scale: 0.72, opacity: 0 }}
              animate={{
                x: [x0, mx, x1],
                y: [y0, my, y1],
                rotate: [-22, -6, 0],
                scale: [0.72, 1.04, 1],
                opacity: [0, 1, 1, 0],
              }}
              transition={{
                delay: sec(item.delay),
                duration: sec(item.duration),
                ease: EASE_OUT,
                times: [0, 0.55, 1],
                opacity: { delay: sec(item.delay), duration: sec(item.duration), times: [0, 0.1, 0.86, 1] },
              }}
              onAnimationComplete={() => done(item.id)}
              style={{ ...at(0, 0), width: w, height: h }}
            >
              <CardBack size={mine ? 'md' : 'xs'} />
            </motion.div>
          )
        }

        // Pot-to-winner award: 3 staggered arced chip stacks sweeping from pot to winner's seat
        const isAward = item.from.at === 'pot'
        const x0 = from.x - 8
        const y0 = from.y - 8
        const x1 = to.x - 8
        const y1 = to.y - 8
        if (isAward) {
          const bursts = [
            { offset: 0, dx: 0, lift: 24 },
            { offset: 55, dx: -10, lift: 30 },
            { offset: 110, dx: 10, lift: 20 },
          ]
          return (
            <div key={item.id} style={layer}>
              {bursts.map((b, idx) => {
                const bx0 = x0 + b.dx * 0.6
                const { mx, my } = arcMid(bx0, y0, x1, y1, b.lift)
                const dur = Math.max(240, item.duration - b.offset)
                return (
                  <motion.div
                    key={idx}
                    initial={{ x: bx0, y: y0, opacity: 0, scale: 0.82 }}
                    animate={{
                      x: [bx0, mx + b.dx, x1],
                      y: [y0, my, y1],
                      scale: [0.82, 1.08, 0.94],
                      opacity: [0, 1, 1, 0],
                    }}
                    transition={{
                      delay: sec(item.delay + b.offset),
                      duration: sec(dur),
                      ease: EASE_IN_OUT,
                      times: [0, 0.5, 1],
                      opacity: { delay: sec(item.delay + b.offset), duration: sec(dur), times: [0, 0.12, 0.84, 1] },
                    }}
                    onAnimationComplete={idx === bursts.length - 1 ? () => done(item.id) : undefined}
                    style={at(0, 0)}
                  >
                    <ChipStack amount={item.amount ?? 1} size={16} />
                  </motion.div>
                )
              })}
            </div>
          )
        }

        // Regular bet chip flight (seat -> bet spot or pot) with subtle 12px arc
        const { mx, my } = arcMid(x0, y0, x1, y1, 12)
        return (
          <motion.div
            key={item.id}
            initial={{ x: x0, y: y0, opacity: 0, scale: 0.85 }}
            animate={{
              x: [x0, mx, x1],
              y: [y0, my, y1],
              scale: [0.85, 1.04, 1],
              opacity: [0, 1, 1, 0],
            }}
            transition={{
              delay: sec(item.delay),
              duration: sec(item.duration),
              ease: EASE_IN_OUT,
              times: [0, 0.5, 1],
              opacity: { delay: sec(item.delay), duration: sec(item.duration), times: [0, 0.12, 0.82, 1] },
            }}
            onAnimationComplete={() => done(item.id)}
            style={at(0, 0)}
          >
            <ChipStack amount={item.amount ?? 1} size={15} />
          </motion.div>
        )
      })}
    </div>
  )
}

/** The chips each player has bet this street, in front of their seat. Swept into the pot when the street ends. */
export function BetSpots({ view, cue, geo }: { view: ClientView; cue: Cue; geo: Geometry }) {
  const reduce = useReducedMotion()
  return (
    <div style={{ ...layer, zIndex: 7 }}>
      <AnimatePresence>
        {view.players.filter((p) => p.currentBet > 0).map((p) => {
          const b = geo.bet(p.userId)
          const delay = reduce ? 0 : (cue.bet[p.userId] ?? 0)
          return (
            <motion.div
              key={`${p.userId}-${view.handNumber}-${view.street}`}
              initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.65, x: 0, y: 0 }}
              animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
              exit={reduce
                ? { opacity: 0, transition: { duration: 0.1 } }
                : { opacity: 0, scale: 0.85, x: geo.pot.x - b.x, y: geo.pot.y - b.y, transition: { duration: sec(MS.sweep), ease: EASE_IN_OUT } }}
              transition={reduce ? { duration: 0.1 } : { delay: sec(delay), type: 'spring', stiffness: 520, damping: 30 }}
              style={{
                ...at(b.x, b.y),
                translate: '-50% -50%',
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                padding: '2px 7px 2px 5px',
                borderRadius: 999,
                background: 'rgba(8, 7, 20, 0.62)',
                border: `1px solid ${T.borderRow}`,
              }}
            >
              <ChipStack amount={p.currentBet} size={15} />
              <span style={{
                fontFamily: T.mono,
                fontVariantNumeric: 'tabular-nums',
                fontSize: 11,
                fontWeight: 600,
                color: T.textPrimary,
              }}>
                <AnimatedNumber value={p.currentBet} delayMs={delay} durationMs={240} />
              </span>
            </motion.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}

function useDelayed<V>(value: V, delayMs: number): V {
  const [shown, setShown] = useState(value)
  useEffect(() => {
    if (delayMs <= 0) { setShown(value); return }
    const id = setTimeout(() => setShown(value), delayMs)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  return shown
}

/** The pot in the middle: 2.5D chips and gold-accented tabular total. */
export function Pot({ view, cue, geo }: { view: ClientView; cue: Cue; geo: Geometry }) {
  const reduce = useReducedMotion()
  const awarded = view.roundAwards?.reduce((s, a) => s + a.amount, 0) ?? 0
  const total = awarded || view.potTotal
  const collected = useDelayed(awarded || view.potTotal - view.players.reduce((s, p) => s + p.currentBet, 0), reduce ? 0 : cue.potCount)
  const gone = awarded > 0 && cue.potLeave === null
  if (total <= 0 || gone) return null
  return (
    <motion.div
      key={`${view.handNumber}-${awarded > 0}`}
      initial={{ opacity: 1 }}
      animate={{ opacity: cue.potLeave !== null ? 0 : 1 }}
      transition={{ delay: sec(reduce ? 0 : (cue.potLeave ?? 0)), duration: 0.12 }}
      style={{ ...layer, zIndex: 6 }}
    >
      <div
        data-testid="pot"
        style={{
          ...at(geo.pot.x, geo.pot.y),
          translate: '-50% -50%',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          padding: '4px 12px',
          borderRadius: 999,
          background: T.glass,
          border: `1px solid ${T.borderBrass}`,
          boxShadow: T.shadowPill,
        }}
      >
        <ChipStack amount={collected > 0 ? collected : total} size={16} />
        <span style={{
          fontFamily: T.mono,
          fontVariantNumeric: 'tabular-nums',
          fontSize: 15,
          fontWeight: 600,
          color: T.textAmberBright,
        }}>
          <AnimatedNumber value={total} delayMs={reduce ? 0 : cue.potCount} />
        </span>
      </div>
    </motion.div>
  )
}
