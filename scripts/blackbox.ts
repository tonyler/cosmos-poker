/**
 * blackbox — human-readable game history viewer.
 *
 * Every action, card dealt, pot award, bust, and fairness seed for a game.
 * Use this for dispute resolution, bug investigation, or explaining to a
 * player exactly what happened.
 *
 * Usage:
 *   pnpm tsx scripts/blackbox.ts                  list last 20 games
 *   pnpm tsx scripts/blackbox.ts <sng_id>          full game log
 */
import pg from 'pg'

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5434/poker',
  max: 3,
})

type Ev = { seq: number; type: string; userId?: string; payload: Record<string, unknown>; at: number }

const BAR  = '═'.repeat(60)
const LINE = '─'.repeat(60)

function chips(n: number): string { return n.toLocaleString() }
function col(s: string, w: number): string { return s.slice(0, w).padEnd(w) }
function ordinal(p: number): string { return ['1st', '2nd', '3rd'][p - 1] ?? `${p}th` }

// ── List mode ────────────────────────────────────────────────────────────────

const sngId = process.argv[2]

if (!sngId) {
  const { rows } = await pool.query<{ sng_id: string; started_at: Date | null; status: string; events: number }>(
    `SELECT h.sng_id, s.started_at, s.status,
            jsonb_array_length(h.event_log) AS events
     FROM hand_histories h
     JOIN sngs s ON s.id::text = h.sng_id
     ORDER BY h.created_at DESC
     LIMIT 20`,
  )
  if (!rows.length) {
    console.log('No completed games found.')
  } else {
    console.log('Recent games:\n')
    for (const r of rows) {
      const date = r.started_at ? new Date(r.started_at).toLocaleString() : 'unknown'
      console.log(`  ${r.sng_id.slice(0, 8)}…  ${date.padEnd(22)}  ${r.status.padEnd(12)}  ${r.events} events`)
    }
    console.log('\npnpm tsx scripts/blackbox.ts <sng_id>')
  }
  await pool.end()
  process.exit(0)
}

// ── Detail mode ──────────────────────────────────────────────────────────────

const { rows: [hist] } = await pool.query(
  `SELECT h.event_log, h.placements,
          s.started_at, s.prize_pool_uatom
   FROM hand_histories h
   JOIN sngs s ON s.id::text = h.sng_id
   WHERE h.sng_id = $1 OR h.table_id = $1`,
  [sngId],
)
if (!hist) {
  console.error(`No game found for: ${sngId}`)
  await pool.end()
  process.exit(1)
}

const events: Ev[] = hist.event_log
const placements: { userId: string; place: number }[] = hist.placements

// Collect all userIds from events to batch-fetch names
const uids = new Set<string>()
for (const e of events) {
  if (e.userId) uids.add(e.userId)
  if (e.type === 'antes_posted')
    for (const p of (e.payload.payments as Array<{ userId: string }>)) uids.add(p.userId)
  if (e.type === 'blinds_posted') {
    uids.add((e.payload.sb as { userId: string }).userId)
    uids.add((e.payload.bb as { userId: string }).userId)
  }
}

const { rows: users } = await pool.query<{ id: string; display: string }>(
  `SELECT id, COALESCE(first_name, username, id::text) AS display FROM users WHERE id = ANY($1)`,
  [[...uids]],
)
const nameMap = new Map(users.map(u => [u.id, u.display]))
const who = (id?: string) => (id ? nameMap.get(id) ?? id.slice(0, 10) : '?')

// Group events into hands (split on each hand_start)
const hands: Ev[][] = []
let cur: Ev[] = []
for (const e of events) {
  if (e.type === 'hand_start' && cur.length) { hands.push(cur); cur = [] }
  cur.push(e)
}
if (cur.length) hands.push(cur)

// ── Header ───────────────────────────────────────────────────────────────────

console.log()
console.log(BAR)
console.log(`GAME  ${sngId}`)
const startedAt = hist.started_at ? new Date(hist.started_at).toLocaleString() : 'unknown'
const prizePool = hist.prize_pool_uatom ? `  ·  prize pool ${chips(Number(hist.prize_pool_uatom))} uatom` : ''
console.log(`      ${startedAt}  ·  ${placements.length} players${prizePool}`)
console.log(BAR)

// ── Hands ────────────────────────────────────────────────────────────────────

for (const hand of hands) {
  const start    = hand.find(e => e.type === 'hand_start')!
  const blindsEv = hand.find(e => e.type === 'blinds_posted')
  const antesEv  = hand.find(e => e.type === 'antes_posted')

  const handNum = start.payload.handNumber as number
  const btnSeat = start.payload.buttonSeat as number

  const sb = blindsEv ? (blindsEv.payload.sb as { userId: string; amount: number }) : null
  const bb = blindsEv ? (blindsEv.payload.bb as { userId: string; amount: number }) : null
  const blindStr = sb && bb ? `${chips(sb.amount)}/${chips(bb.amount)}` : '?'

  const pad = Math.max(2, 24 - String(handNum).length)
  console.log()
  console.log(`── HAND ${handNum} ${'─'.repeat(pad)}  BTN seat ${btnSeat}  ·  blinds ${blindStr}`)
  console.log()

  // Hole cards (includes all players — full information)
  const dealt = hand.filter(e => e.type === 'cards_dealt')
  if (dealt.length) {
    const parts = dealt.map(e => `${col(who(e.userId), 12)} [${(e.payload.cards as string[]).join(' ')}]`)
    console.log(`  Cards   ${parts.join('   ')}`)
  }

  // Antes
  if (antesEv) {
    const pmts = (antesEv.payload.payments as Array<{ userId: string; amount: number }>)
      .map(p => `${who(p.userId)} ${chips(p.amount)}`)
      .join('   ')
    console.log(`  Antes   ${pmts}`)
  }

  // Blinds
  if (sb && bb) {
    console.log(`  Blinds  ${who(sb.userId)} ${chips(sb.amount)} (SB)   ${who(bb.userId)} ${chips(bb.amount)} (BB)`)
  }

  // Walk remaining events street by street
  let streetPrinted = false   // have we printed the Preflop header yet?

  for (const e of hand) {
    if (e.type === 'street_start') {
      const street = e.payload.street as string
      const cards  = e.payload.communityCards as string[] | undefined
      console.log()
      console.log(`  ${street[0].toUpperCase() + street.slice(1)}${cards?.length ? `  [${cards.join(' ')}]` : ''}`)
      streetPrinted = true
    }

    if (e.type === 'action') {
      if (!streetPrinted) {
        console.log()
        console.log(`  Preflop`)
        streetPrinted = true
      }
      const action = (e.payload.action as string).padEnd(8)
      const amount = e.payload.amount != null ? `  ${chips(e.payload.amount as number)}` : ''
      console.log(`    ${col(who(e.userId), 16)}  ${action}${amount}`)
    }

    if (e.type === 'pot_awarded') {
      console.log()
      console.log(`  ✓  ${who(e.userId)} wins ${chips(e.payload.amount as number)}`)
    }

    if (e.type === 'player_eliminated') {
      console.log(`  ✗  ${who(e.userId)} eliminated  (${ordinal(e.payload.finishPlace as number)})`)
    }

    if (e.type === 'seed_reveal') {
      const seed = e.payload.seed as string
      console.log()
      console.log(`  seed  ${seed.slice(0, 40)}…  (provably fair shuffle)`)
    }
  }

  console.log()
  console.log(LINE)
}

// ── Results ──────────────────────────────────────────────────────────────────

console.log()
console.log(BAR)
console.log('RESULTS')
console.log()
for (const p of [...placements].sort((a, b) => a.place - b.place)) {
  const marker = p.place === 1 ? '  ← winner' : ''
  console.log(`  ${p.place}  ${col(who(p.userId), 24)}${marker}`)
}
console.log()
console.log(BAR)
console.log()

await pool.end()
