#!/usr/bin/env node
/**
 * MEOW Full-Access UI & In-Game Visual Inspector.
 *
 * Gives any testing agent complete, deterministic, non-destructive access to
 * EVERY screen, 3D in-game table state (Poker & Chess), overlay, and interactive
 * control across mobile & desktop viewports -- either against the live deployed
 * bundle (https://tonyler.is-not-a.dev/poker/) or any local build directory.
 *
 * Zero live wallet keys, zero live DB mutations, zero real ATOM spent.
 *
 * Usage:
 *   node docs/qa/ui-inspector.mjs [options]
 *
 * Options:
 *   --target live|dist|url     Target bundle (default: live)
 *   --url <url>                Explicit base URL when --target url
 *   --dist <dir>               Dist folder when --target dist (default: apps/miniapp/dist)
 *   --viewports <csv|all>      mobile-keplr,mobile-390,mobile-320,desktop (default: mobile-keplr,desktop)
 *   --scenes <csv|group|all>   all | lobby | poker | chess | comma list of scene ids (default: all)
 *   --out <dir>                Output directory for PNGs, report.json, summary.md
 *   --webgl on|off             Enable SwiftShader WebGL 3D (default: on)
 *   --concurrency <n>          Parallel pages per run (default: 3)
 *   --no-live-probe            Skip unmocked live /health & /api probe
 *   --list                     List all available viewports and scenes
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')
const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const LIVE_URL = process.env.MEOW_LIVE_URL || 'https://tonyler.is-not-a.dev/poker/'

const UUID_TABLE = '11111111-1111-4111-8111-111111111111'
const UUID_WAITING = '22222222-2222-4222-8222-222222222222'
const CHESS_MATCH_ID = 'chess-qa-match-01'
const MOCK_TOKEN = 'qa-ui-inspector-token'

const VIEWPORTS = {
  'mobile-keplr': { width: 360, height: 740, deviceScaleFactor: 1, hasTouch: true, isMobile: true, label: 'Keplr Mobile (360x740)' },
  'mobile-390': { width: 390, height: 844, deviceScaleFactor: 1, hasTouch: true, isMobile: true, label: 'Mobile (390x844)' },
  'mobile-320': { width: 320, height: 568, deviceScaleFactor: 1, hasTouch: true, isMobile: true, label: 'Small Mobile SE (320x568)' },
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1, hasTouch: false, isMobile: false, label: 'Desktop (1440x900)' },
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
}

// ---- Deterministic Fixtures ----

const MOCK_ME_BASE = {
  id: 'usr_hero',
  telegramId: null,
  walletAddress: 'cosmos1exyxrpp3afkf4a2n5xp3ert63d46rdmhlsqrya',
  firstName: 'Tony',
  username: 'tonyler',
  displayName: 'tonyler',
  customPhoto: null,
  isAdmin: false,
  activeGameId: null,
  activeChessMatchId: null,
}

const MOCK_CONFIG = {
  walletEscrowEnabled: true,
  walletEscrowAddress: 'cosmos19rugft9y6aah4sx9pd37lzj7ects0x35re5h49',
  walletFeeGranter: 'cosmos18npda0r8e5qg4dsr0rn84pgt2dts6ld6l3amna',
  chainId: 'cosmoshub-4',
  rpcUrl: 'https://cosmos-rpc.publicnode.com',
  bech32Prefix: 'cosmos',
  denom: 'uatom',
  coinDenom: 'ATOM',
  chainName: 'Cosmos Hub',
  depositAddress: 'cosmos19rugft9y6aah4sx9pd37lzj7ects0x35re5h49',
  withdrawalFeeUatom: 2500,
}

const MOCK_NAMES = {
  usr_hero: { firstName: 'Tony', username: 'tonyler', displayName: 'tonyler', photoUrl: null, customPhoto: null },
  usr_ada: { firstName: 'Ada', username: 'ada_bot', displayName: 'ada_bot', photoUrl: null, customPhoto: null },
  usr_grace: { firstName: 'Grace', username: 'grace_bot', displayName: 'grace_bot', photoUrl: null, customPhoto: null },
  usr_alan: { firstName: 'Alan', username: 'alan_turing', displayName: 'alan_turing', photoUrl: null, customPhoto: null },
  usr_linus: { firstName: 'Linus', username: 'linus_bot', displayName: 'linus_bot', photoUrl: null, customPhoto: null },
  usr_kat: { firstName: 'Kat', username: 'whiskers_99', displayName: 'whiskers_99', photoUrl: null, customPhoto: null },
}

const MOCK_SNGS = [
  { id: UUID_WAITING, buyIn: '1000000', fee: '0', prize_pool_uatom: '6000000', maxPlayers: 6, registeredCount: 4, status: 'open', botsEnabled: false, myRegistered: true },
  { id: 'sng-free-bots', buyIn: '0', fee: '0', maxPlayers: 6, registeredCount: 2, status: 'open', botsEnabled: true, myRegistered: false },
  { id: 'sng-paid-4max', buyIn: '500000', fee: '0', maxPlayers: 4, registeredCount: 1, status: 'open', botsEnabled: false, myRegistered: false },
]

const MOCK_CHESS_LIST = [
  {
    id: 'chess-open-free', status: 'open', creatorId: 'usr_ada', joinerId: null, botMatch: false,
    whiteUserId: 'usr_ada', blackUserId: null, buyInUatom: '0', feeUatom: '0', prizePoolUatom: '0',
    timeControl: { initialTimeMs: 300_000, incrementMs: 0 }, result: null, winnerId: null, resultReason: null,
    createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
    playerNames: { usr_ada: 'ada_bot' },
  },
  {
    id: 'chess-open-paid', status: 'open', creatorId: 'usr_grace', joinerId: null, botMatch: false,
    whiteUserId: 'usr_grace', blackUserId: null, buyInUatom: '1000000', feeUatom: '0', prizePoolUatom: '2000000',
    timeControl: { initialTimeMs: 600_000, incrementMs: 3000 }, result: null, winnerId: null, resultReason: null,
    createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
    playerNames: { usr_grace: 'grace_bot' },
  },
]

function makePokerBase(overrides = {}) {
  const now = Date.now()
  return {
    sngId: UUID_TABLE,
    handNumber: 4,
    myUserId: 'usr_hero',
    myHoleCards: ['Ah', 'Kd'],
    communityCards: [],
    players: [
      { userId: 'usr_hero', seatIndex: 0, stack: 1450, currentBet: 50, status: 'active', isActing: true, role: null, lastAction: null },
      { userId: 'usr_ada', seatIndex: 1, stack: 1500, currentBet: 50, status: 'active', isActing: false, role: 'sb', lastAction: { type: 'call', amount: 50 } },
      { userId: 'usr_grace', seatIndex: 2, stack: 1400, currentBet: 100, status: 'active', isActing: false, role: 'bb', lastAction: null },
      { userId: 'usr_alan', seatIndex: 3, stack: 2100, currentBet: 0, status: 'folded', isActing: false, role: null, lastAction: { type: 'fold' } },
      { userId: 'usr_linus', seatIndex: 4, stack: 1850, currentBet: 100, status: 'active', isActing: false, role: null, lastAction: { type: 'call', amount: 100 } },
      { userId: 'usr_kat', seatIndex: 5, stack: 1650, currentBet: 0, status: 'active', isActing: false, role: 'btn', lastAction: null },
    ],
    pots: [{ amount: 300, eligiblePlayers: ['usr_hero', 'usr_ada', 'usr_grace', 'usr_linus', 'usr_kat'] }],
    potTotal: 300,
    currentBet: 100,
    actingUserId: 'usr_hero',
    actingDeadline: now + 22_000,
    transitionEndsAt: null,
    street: 'preflop',
    legalActions: [
      { action: 'fold' },
      { action: 'call', minAmount: 50, maxAmount: 50 },
      { action: 'raise', minAmount: 150, maxAmount: 1450 },
    ],
    minRaise: 150,
    blindLevel: { level: 2, smallBlind: 50, bigBlind: 100, ante: 0, durationMs: 300_000 },
    buttonSeat: 5,
    levelEndsAt: now + 185_000,
    turnTimeoutMs: 45_000,
    status: 'running',
    finishPlacements: [],
    ...overrides,
  }
}

function makePokerFlopPotTimer() {
  const now = Date.now()
  return makePokerBase({
    handNumber: 2,
    myHoleCards: ['Qs', 'Jh'],
    communityCards: ['7h', '2d', 'Kc'],
    players: [
      { userId: 'usr_hero', seatIndex: 0, stack: 1450, currentBet: 0, status: 'active', isActing: false, role: 'btn', lastAction: { type: 'check' } },
      { userId: 'usr_ada', seatIndex: 1, stack: 1400, currentBet: 50, status: 'active', isActing: true, role: 'sb', lastAction: null },
      { userId: 'usr_grace', seatIndex: 2, stack: 1550, currentBet: 0, status: 'active', isActing: false, role: 'bb', lastAction: { type: 'check' } },
      { userId: 'usr_alan', seatIndex: 3, stack: 1500, currentBet: 0, status: 'folded', isActing: false, role: null, lastAction: { type: 'fold' } },
    ],
    pots: [{ amount: 150, eligiblePlayers: ['usr_hero', 'usr_ada', 'usr_grace'] }],
    potTotal: 150,
    currentBet: 50,
    actingUserId: 'usr_ada',
    actingDeadline: now + 18_000,
    street: 'flop',
    legalActions: [],
    buttonSeat: 0,
  })
}

function makePokerRiverAllin() {
  const now = Date.now()
  return makePokerBase({
    handNumber: 9,
    myHoleCards: ['Ah', 'Kd'],
    communityCards: ['2h', '7d', 'Qc', '9s', '3h'],
    players: [
      { userId: 'usr_hero', seatIndex: 0, stack: 1450, currentBet: 100, status: 'active', isActing: true, role: null, lastAction: null },
      { userId: 'usr_ada', seatIndex: 1, stack: 2800, currentBet: 0, status: 'folded', isActing: false, role: 'btn', lastAction: { type: 'fold' } },
      { userId: 'usr_grace', seatIndex: 2, stack: 0, currentBet: 450, status: 'allin', isActing: false, role: 'sb', lastAction: { type: 'allin', amount: 450 } },
      { userId: 'usr_alan', seatIndex: 3, stack: 3100, currentBet: 450, status: 'active', isActing: false, role: 'bb', lastAction: { type: 'call', amount: 450 } },
      { userId: 'usr_linus', seatIndex: 4, stack: 500, currentBet: 200, status: 'active', isActing: false, role: null, lastAction: { type: 'call', amount: 200 } },
      { userId: 'usr_kat', seatIndex: 5, stack: 0, currentBet: 0, status: 'eliminated', isActing: false, finishPlace: 6, role: null, lastAction: null },
    ],
    pots: [
      { amount: 2400, eligiblePlayers: ['usr_hero', 'usr_grace', 'usr_alan', 'usr_linus'] },
      { amount: 700, eligiblePlayers: ['usr_hero', 'usr_alan', 'usr_linus'] },
    ],
    potTotal: 3100,
    currentBet: 450,
    actingUserId: 'usr_hero',
    actingDeadline: now + 14_000,
    street: 'river',
    legalActions: [
      { action: 'fold' },
      { action: 'call', minAmount: 350, maxAmount: 350 },
      { action: 'raise', minAmount: 700, maxAmount: 1450 },
    ],
    finishPlacements: [{ userId: 'usr_kat', place: 6 }],
  })
}

function makePokerShowdown() {
  const base = makePokerRiverAllin()
  return {
    ...base,
    street: 'showdown',
    actingUserId: null,
    actingDeadline: null,
    legalActions: [],
    potTotal: 0,
    players: base.players.map((p) => ({
      ...p,
      currentBet: 0,
      isActing: false,
      status: p.status === 'eliminated' ? 'eliminated' : 'active',
      stack: p.userId === 'usr_alan' ? 6200 : p.stack,
    })),
    roundAwards: [{ userId: 'usr_alan', amount: 3100, handName: "Three of a Kind, Q's" }],
    revealedHands: [
      { userId: 'usr_hero', cards: ['Ah', 'Kd'], handName: 'A High', bestFive: ['Ah', 'Kd', 'Qc', '9s', '7d'] },
      { userId: 'usr_ada', cards: ['9d', '9c'], handName: "Three of a Kind, 9's", bestFive: ['9d', '9c', '9s', 'Qc', '7d'] },
      { userId: 'usr_grace', cards: ['Qs', 'Jc'], handName: "Pair, Q's", bestFive: ['Qs', 'Qc', 'Jc', '9s', '7d'] },
      { userId: 'usr_alan', cards: ['Qd', 'Qh'], handName: "Three of a Kind, Q's", bestFive: ['Qd', 'Qh', 'Qc', '9s', '7d'] },
      { userId: 'usr_linus', cards: ['7h', '7s'], handName: "Three of a Kind, 7's", bestFive: ['7h', '7s', '7d', 'Qc', '9s'] },
    ],
    finishPlacements: [
      { userId: 'usr_hero', place: 1 },
      { userId: 'usr_alan', place: 2 },
      { userId: 'usr_linus', place: 3 },
      { userId: 'usr_grace', place: 4 },
      { userId: 'usr_ada', place: 5 },
      { userId: 'usr_kat', place: 6 },
    ],
  }
}

const MOCK_HAND_HISTORY = {
  tableId: UUID_TABLE,
  sngId: UUID_TABLE,
  placements: [
    { userId: 'usr_hero', place: 1 },
    { userId: 'usr_alan', place: 2 },
    { userId: 'usr_linus', place: 3 },
  ],
  events: [
    { seq: 1, type: 'hand_start', payload: { handNumber: 1 }, at: Date.now() - 180_000 },
    { seq: 2, type: 'hole_cards', userId: 'usr_hero', payload: { cards: ['Ah', 'Kd'] }, at: Date.now() - 179_000 },
    { seq: 3, type: 'street_start', payload: { street: 'flop', cards: ['As', '7d', '2c'] }, at: Date.now() - 170_000 },
    { seq: 4, type: 'street_start', payload: { street: 'turn', cards: ['As', '7d', '2c', '9h'] }, at: Date.now() - 165_000 },
    { seq: 5, type: 'pot_awarded', userId: 'usr_hero', payload: { amount: 900, handName: "Pair, A's" }, at: Date.now() - 160_000 },
    { seq: 6, type: 'hand_start', payload: { handNumber: 2 }, at: Date.now() - 120_000 },
    { seq: 7, type: 'hole_cards', userId: 'usr_hero', payload: { cards: ['Qd', 'Qh'] }, at: Date.now() - 119_000 },
    { seq: 8, type: 'street_start', payload: { street: 'river', cards: ['Qs', '8c', '4d', '2h', 'Jc'] }, at: Date.now() - 110_000 },
    { seq: 9, type: 'player_eliminated', userId: 'usr_linus', payload: { finishPlace: 3 }, at: Date.now() - 108_000 },
    { seq: 10, type: 'pot_awarded', userId: 'usr_hero', payload: { amount: 2400, handName: "Three of a Kind, Q's" }, at: Date.now() - 105_000 },
  ],
}

const CHESS_WIRE_OPENING = {
  matchId: CHESS_MATCH_ID,
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  botMatch: false,
  color: 'white',
  turn: 'white',
  status: 'active',
  result: null,
  clocks: { white: 298_000, black: 300_000 },
  drawOfferedBy: null,
  inCheck: false,
  moves: [],
  legalMoves: ['e2e4', 'e2e3', 'd2d4', 'd2d3', 'g1f3', 'b1c3', 'c2c4'],
}

const CHESS_WIRE_MIDGAME_CHECK = {
  matchId: CHESS_MATCH_ID,
  fen: 'r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQ1RK1 w - - 0 7',
  botMatch: false,
  color: 'white',
  turn: 'white',
  status: 'active',
  result: null,
  clocks: { white: 18_400, black: 142_000 },
  drawOfferedBy: 'black',
  inCheck: true,
  moves: [
    { uci: 'e2e4', san: 'e4' }, { uci: 'e7e5', san: 'e5' },
    { uci: 'g1f3', san: 'Nf3' }, { uci: 'b8c6', san: 'Nc6' },
    { uci: 'f1c4', san: 'Bc4' }, { uci: 'f8c5', san: 'Bc5' },
    { uci: 'd2d3', san: 'd3' }, { uci: 'g8f6', san: 'Nf6' },
    { uci: 'e1g1', san: 'O-O' }, { uci: 'd7d6', san: 'd6' },
    { uci: 'c2c3', san: 'c3' }, { uci: 'e8g8', san: 'O-O' },
  ],
  legalMoves: ['g1h1', 'c1e3', 'd3d4'],
}

const CHESS_WIRE_BLACK_POV = {
  matchId: CHESS_MATCH_ID,
  fen: '4k3/8/8/8/8/8/4p3/3R1K2 b - - 0 42',
  botMatch: false,
  color: 'black',
  turn: 'black',
  status: 'active',
  result: null,
  clocks: { white: 64_000, black: 41_000 },
  drawOfferedBy: null,
  inCheck: false,
  moves: [
    { uci: 'e4e3', san: 'e3' }, { uci: 'f2f1', san: 'Kf1' },
    { uci: 'e3e2', san: 'e2+' }, { uci: 'd2d1', san: 'Rd1' },
  ],
  legalMoves: ['e2d1q', 'e2d1r', 'e2d1b', 'e2d1n', 'e8d7', 'e8e7'],
}

// ---- Scene Catalog ----

const SCENES = [
  { id: 'connect', group: 'lobby', description: 'Connect wallet screen when signed out' },
  { id: 'lobby-poker', group: 'lobby', description: 'Signed-in Poker lobby (free + paid + bots + GitHub)' },
  { id: 'lobby-poker-create', group: 'lobby', description: 'Poker New Table creation form (paid unlocked)' },
  { id: 'lobby-chess', group: 'lobby', description: 'Signed-in Chess lobby (free + paid matches)' },
  { id: 'lobby-chess-create', group: 'lobby', description: 'Chess New Match creation form (time controls + paid)' },
  { id: 'poker-waiting', group: 'lobby', description: 'Poker WaitingRoom with payout split preview' },
  { id: 'chess-waiting', group: 'lobby', description: 'ChessWaiting room with elapsed clock' },
  { id: 'profile-settings', group: 'lobby', description: 'ProfileSettings + Support MEOW donate row' },
  { id: 'poker-preflop-acting', group: 'poker', description: '3D Poker Preflop, 6-max, Hero acting with Fold/Call/Raise' },
  { id: 'poker-raise-sizer', group: 'poker', description: '3D Poker Raise sizer expanded (presets + slider + input)' },
  { id: 'poker-flop-pot-timer', group: 'poker', description: '3D Poker Flop, Pot 150, ada_bot SB + TimerRing active' },
  { id: 'poker-river-allin', group: 'poker', description: '3D Poker River, 5 board cards, side pot, all-in & folded seats' },
  { id: 'poker-showdown', group: 'poker', description: '3D Poker Showdown with 5 revealed hands & winner highlight' },
  { id: 'poker-menu-log-vote', group: 'poker', description: '3D Poker TableMenu dropdown, Hand Log, and VoteEndModal' },
  { id: 'poker-result', group: 'poker', description: 'Poker Result screen (1st place win + payouts + standings)' },
  { id: 'poker-hand-history', group: 'poker', description: 'Poker HandHistory screen with cards & eliminations' },
  { id: 'chess-3d-opening', group: 'chess', description: '3D Chess First-Person opening position (White POV)' },
  { id: 'chess-3d-midgame-check', group: 'chess', description: '3D Chess midgame: check, low clock, move strip, draw offer' },
  { id: 'chess-3d-black-pov', group: 'chess', description: '3D Chess Black POV flipped camera + resign confirm test' },
  { id: 'chess-result', group: 'chess', description: 'Chess Result screen (Win by checkmate + View moves PGN)' },
]

// ---- Static Server for --target dist ----

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0])
      const clean = urlPath.replace(/^\/poker\/?/, '').replace(/^\/+/, '')
      let filePath = path.join(rootDir, clean || 'index.html')
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(rootDir, 'index.html')
      }
      const ext = path.extname(filePath)
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
      fs.createReadStream(filePath).pipe(res)
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({ server, url: `http://127.0.0.1:${addr.port}/poker/` })
    })
  })
}

// ---- Geometry, Overlap, Clipping & Visual Health Audit ----

async function inspectPage(page, sceneId, viewportMeta) {
  return page.evaluate(({ sceneId: sid, vp }) => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    const docOverflowX = Math.max(0, Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth))
    const docOverflowY = Math.max(0, Math.round(document.documentElement.scrollHeight - document.documentElement.clientHeight))

    const isVisible = (el) => {
      if (!el) return false
      if (el.closest('.t3-sr, .lg-sr, [aria-hidden="true"]')) return false
      const st = getComputedStyle(el)
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) < 0.05) return false
      const r = el.getBoundingClientRect()
      return r.width > 1 && r.height > 1
    }

    const rectOf = (el) => {
      const r = el.getBoundingClientRect()
      return {
        x: Math.round(r.left),
        y: Math.round(r.top),
        w: Math.round(r.width),
        h: Math.round(r.height),
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
      }
    }

    const intersect = (a, b) => {
      const x1 = Math.max(a.x, b.x)
      const y1 = Math.max(a.y, b.y)
      const x2 = Math.min(a.right, b.right)
      const y2 = Math.min(a.bottom, b.bottom)
      if (x2 <= x1 || y2 <= y1) return null
      const area = (x2 - x1) * (y2 - y1)
      const minArea = Math.max(1, Math.min(a.w * a.h, b.w * b.h))
      return { w: x2 - x1, h: y2 - y1, area, pct: Math.round((area / minArea) * 100) }
    }

    const labelOf = (el) => {
      const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join('.') : ''
      const tid = el.getAttribute('data-testid')
      const txt = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 28)
      return `${el.tagName.toLowerCase()}${tid ? `[${tid}]` : cls ? `.${cls}` : ''}${txt ? `("${txt}")` : ''}`
    }

    // 1. Viewport clipping check on key interactive & HUD elements
    const hudSelectors = [
      'button',
      '.t3-pot', '.t3-plate', '.t3-seat', '.t3-hole', '.t3-mine', '.t3-wager', '.t3-badge', '.t3-sheet', '.t3-drop',
      '.lg-player', '.lg-strip', '.lg-outcome h1', '.lg-panel',
    ].join(',')

    const clipped = []
    const tinyTouchTargets = []
    const visibleButtons = []

    for (const el of document.querySelectorAll(hudSelectors)) {
      if (!isVisible(el)) continue
      // Skip items inside scrollable containers that are simply scrolled below fold on lobby/history
      const scrollable = el.closest('.lg-scroll, .lg-body')
      const r = rectOf(el)
      const outLeft = r.x < -2
      const outRight = r.right > vw + 2
      const outTop = !scrollable && r.y < -2
      const outBottom = !scrollable && r.bottom > vh + 2
      if (outLeft || outRight || outTop || outBottom) {
        clipped.push({
          el: labelOf(el),
          rect: r,
          edges: [outLeft && 'left', outRight && 'right', outTop && 'top', outBottom && 'bottom'].filter(Boolean),
        })
      }
      if (el.tagName === 'BUTTON') {
        visibleButtons.push({ el, label: labelOf(el), rect: r })
        if (vp.hasTouch && (r.h < 34 || r.w < 34)) {
          tinyTouchTargets.push({ el: labelOf(el), w: r.w, h: r.h })
        }
      }
    }

    // 2. Pairwise HUD overlap checks (critical in-game collisions)
    const overlaps = []
    const checkPair = (kind, aEl, bEl, minPct = 10) => {
      if (!aEl || !bEl || aEl === bEl || aEl.contains(bEl) || bEl.contains(aEl)) return
      if (!isVisible(aEl) || !isVisible(bEl)) return
      const ra = rectOf(aEl)
      const rb = rectOf(bEl)
      const ov = intersect(ra, rb)
      if (ov && ov.pct >= minPct && ov.w >= 3 && ov.h >= 3) {
        overlaps.push({ kind, a: labelOf(aEl), b: labelOf(bEl), ...ov, aRect: ra, bRect: rb })
      }
    }

    // 2a. TimerRing vs Role badge / Nameplate text inside every .t3-plate and .t3-mine
    for (const plate of document.querySelectorAll('.t3-plate, .t3-mine')) {
      const timer = plate.querySelector('svg')
      const role = plate.querySelector('.t3-role')
      const name = plate.querySelector('.t3-name')
      if (timer && role) checkPair('timer-vs-role', timer, role, 5)
      if (timer && name) checkPair('timer-vs-name', timer, name, 5)
    }

    // 2b. Pot pill vs seats, wagers, hole cards
    const pot = document.querySelector('.t3-pot')
    if (pot) {
      for (const other of document.querySelectorAll('.t3-seat, .t3-wager, .t3-hole')) {
        checkPair('pot-vs-hud', pot, other, 8)
      }
    }

    // 2c. Seat-to-seat overlaps
    const seats = [...document.querySelectorAll('.t3-seat')]
    for (let i = 0; i < seats.length; i++) {
      for (let j = i + 1; j < seats.length; j++) {
        checkPair('seat-vs-seat', seats[i], seats[j], 12)
      }
    }

    // 2d. Hole cards vs action rail / my chips
    const hole = document.querySelector('.t3-hole')
    const rail = document.querySelector('.t3-rail')
    const myChips = document.querySelector('.t3-mine')
    if (hole && rail) checkPair('hole-vs-rail', hole, rail, 12)
    if (hole && myChips) checkPair('hole-vs-chips', hole, myChips, 12)

    // 2e. Chess player bars vs action bar / move strip
    const players = [...document.querySelectorAll('.lg-player')]
    const strip = document.querySelector('.lg-strip')
    const chessRows = document.querySelector('.lg-chess .t3-rows')
    for (const p of players) {
      if (strip) checkPair('chess-player-vs-strip', p, strip, 8)
      if (chessRows) checkPair('chess-player-vs-actions', p, chessRows, 8)
    }

    // 2f. Button-vs-button overlaps (excluding intentional stacked overlays)
    for (let i = 0; i < visibleButtons.length; i++) {
      for (let j = i + 1; j < visibleButtons.length; j++) {
        const a = visibleButtons[i]
        const b = visibleButtons[j]
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue
        const ov = intersect(a.rect, b.rect)
        if (ov && ov.pct >= 15 && ov.w >= 4 && ov.h >= 4) {
          overlaps.push({ kind: 'button-vs-button', a: a.label, b: b.label, ...ov })
        }
      }
    }

    // 3. WebGL / Canvas status
    const canvases = [...document.querySelectorAll('canvas')].map((c) => {
      const r = rectOf(c)
      return { w: r.w, h: r.h, attrW: c.width, attrH: c.height }
    })
    const stageLive = document.querySelector('.lg-stage')?.getAttribute('data-live') ?? null
    const chess3d = document.querySelector('[data-screen="chess"]')?.getAttribute('data-3d') ?? null
    const table3d = Boolean(document.querySelector('[data-testid="table-3d"]'))

    // 4. Typography & forbidden text check
    const bodyFont = getComputedStyle(document.body).fontFamily
    const loadedFonts = [...(document.fonts || [])].filter((f) => f.status === 'loaded').map((f) => f.family)
    const uniqueLoadedFonts = [...new Set(loadedFonts)]
    const bodyText = document.body.innerText || ''
    const forbiddenMatch = bodyText.match(/chihuahua|huahua|faucet|testnet|what is keplr|how money works|welcome to meow|\u2014/i)?.[0] ?? null

    // 5. Screen attribute
    const activeScreen = document.querySelector('[data-screen]')?.getAttribute('data-screen') ?? 'unknown'

    return {
      sceneId: sid,
      activeScreen,
      viewport: { vw, vh },
      docOverflowX,
      docOverflowY,
      clipped: clipped.slice(0, 20),
      overlaps: overlaps.slice(0, 20),
      tinyTouchTargets: tinyTouchTargets.slice(0, 15),
      canvases,
      stageLive,
      table3d,
      chess3d,
      bodyFont,
      loadedFonts: uniqueLoadedFonts,
      forbiddenMatch,
      buttonCount: visibleButtons.length,
    }
  }, { sceneId, vp: viewportMeta })
}

// ---- In-memory static asset cache (makes 40+ scenes 5-8x faster) ----

const assetCache = new Map()

async function fetchCachedAsset(url) {
  if (assetCache.has(url)) return assetCache.get(url)
  const pending = fetch(url)
    .then(async (res) => ({
      status: res.status,
      contentType: res.headers.get('content-type') || 'application/octet-stream',
      body: Buffer.from(await res.arrayBuffer()),
    }))
    .catch(() => null)
  assetCache.set(url, pending)
  return pending
}

// ---- Per-Scene Driver ----

async function runScene(browser, baseUrl, scene, vpName, vpMeta, outDir, webglOn, useAssetCache) {
  const context = await browser.newContext({
    viewport: { width: vpMeta.width, height: vpMeta.height },
    deviceScaleFactor: vpMeta.deviceScaleFactor,
    hasTouch: vpMeta.hasTouch,
    isMobile: vpMeta.isMobile,
    reducedMotion: 'no-preference',
  })
  const page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  const wsSent = []

  page.on('pageerror', (err) => pageErrors.push(String(err)))
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const txt = msg.text()
    if (txt.includes("Content Security Policy directive 'frame-ancestors' is ignored when delivered via a <meta>")) return
    consoleErrors.push(txt)
  })

  // Determine initial session & active game state for this scene
  const signedIn = scene.id !== 'connect'
  const mePayload = { ...MOCK_ME_BASE }
  let pokerView = null
  let chessWire = null
  let chessMatchInfo = {
    id: CHESS_MATCH_ID,
    status: 'running',
    roomStatus: 'running',
    finishedAt: null,
    creatorId: 'usr_hero',
    joinerId: 'usr_ada',
    whiteUserId: 'usr_hero',
    blackUserId: 'usr_ada',
    timeControl: { initialTimeMs: 300_000, incrementMs: 0 },
    buyInUatom: '1000000',
    feeUatom: '0',
    prizePoolUatom: '2000000',
    result: null,
    resultReason: null,
    playerNames: { usr_hero: 'tonyler', usr_ada: 'ada_bot' },
  }

  if (scene.id === 'poker-preflop-acting' || scene.id === 'poker-raise-sizer') {
    mePayload.activeGameId = UUID_TABLE
    pokerView = makePokerBase()
  } else if (scene.id === 'poker-flop-pot-timer') {
    mePayload.activeGameId = UUID_TABLE
    pokerView = makePokerFlopPotTimer()
  } else if (scene.id === 'poker-river-allin') {
    mePayload.activeGameId = UUID_TABLE
    pokerView = makePokerRiverAllin()
  } else if (scene.id === 'poker-showdown') {
    mePayload.activeGameId = UUID_TABLE
    pokerView = makePokerShowdown()
  } else if (scene.id === 'poker-menu-log-vote') {
    mePayload.activeGameId = UUID_TABLE
    pokerView = makePokerBase({ actingUserId: null, actingDeadline: null, legalActions: [] })
  } else if (scene.id === 'poker-result' || scene.id === 'poker-hand-history') {
    mePayload.activeGameId = UUID_TABLE
    pokerView = { ...makePokerShowdown(), status: 'finished' }
  } else if (scene.id === 'chess-waiting') {
    mePayload.activeChessMatchId = CHESS_MATCH_ID
    chessMatchInfo = { ...chessMatchInfo, status: 'open', roomStatus: undefined, joinerId: null, blackUserId: null }
  } else if (scene.id === 'chess-3d-opening') {
    mePayload.activeChessMatchId = CHESS_MATCH_ID
    chessWire = CHESS_WIRE_OPENING
  } else if (scene.id === 'chess-3d-midgame-check') {
    mePayload.activeChessMatchId = CHESS_MATCH_ID
    chessWire = CHESS_WIRE_MIDGAME_CHECK
  } else if (scene.id === 'chess-3d-black-pov') {
    mePayload.activeChessMatchId = CHESS_MATCH_ID
    chessMatchInfo = { ...chessMatchInfo, whiteUserId: 'usr_ada', blackUserId: 'usr_hero' }
    chessWire = CHESS_WIRE_BLACK_POV
  } else if (scene.id === 'chess-result') {
    mePayload.activeChessMatchId = CHESS_MATCH_ID
    chessMatchInfo = {
      ...chessMatchInfo,
      status: 'finished',
      roomStatus: 'finished',
      finishedAt: new Date().toISOString(),
      result: 'white',
      resultReason: 'checkmate',
    }
  }

  if (signedIn) {
    await page.addInitScript((tok) => {
      try {
        localStorage.setItem('meow:session:mainnet', tok)
      } catch {
        // ignore
      }
    }, MOCK_TOKEN)
  } else {
    await page.addInitScript(() => {
      try {
        localStorage.removeItem('meow:session:mainnet')
      } catch {
        // ignore
      }
    })
  }

  // Cache live static assets & Google Fonts in RAM across scenes
  if (useAssetCache) {
    await page.route('**/*', async (route) => {
      const reqUrl = route.request().url()
      if (reqUrl.includes('/api/') || reqUrl.startsWith('ws:') || reqUrl.startsWith('wss:') || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
        return route.fallback()
      }
      if (reqUrl.startsWith('https://fonts.googleapis.com/') || reqUrl.startsWith('https://fonts.gstatic.com/') || reqUrl.startsWith(baseUrl.replace(/\/+$/, ''))) {
        const cached = await fetchCachedAsset(reqUrl)
        if (cached) {
          return route.fulfill({ status: cached.status, contentType: cached.contentType, body: cached.body })
        }
      }
      return route.fallback()
    })
  }

  // Mock REST APIs deterministically (keeps static assets & Google Fonts real on live target!)
  await page.route('**/api/**', async (route) => {
    const reqUrl = route.request().url()
    const method = route.request().method()
    const json = (data, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) })

    if (reqUrl.includes('/api/config')) return json(MOCK_CONFIG)
    if (reqUrl.includes('/api/me')) {
      if (!signedIn) return json({ error: 'Unauthorized' }, 401)
      if (method === 'PATCH') return json({ displayName: mePayload.displayName, customPhoto: null })
      return json(mePayload)
    }
    if (reqUrl.includes(`/api/sngs/${UUID_TABLE}/hand-history`)) return json(MOCK_HAND_HISTORY)
    if (reqUrl.includes(`/api/sngs/${UUID_TABLE}`)) {
      return json({
        id: UUID_TABLE,
        buyIn: '1000000',
        fee: '0',
        prize_pool_uatom: '6000000',
        maxPlayers: 6,
        registeredCount: 6,
        status: (scene.id === 'poker-result' || scene.id === 'poker-hand-history') ? 'finished' : 'running',
        myRegistered: true,
        myFinishPlace: 1,
        myPayoutUatom: '3900000',
        payoutsUatom: { usr_hero: '3900000', usr_alan: '2100000' },
      })
    }
    if (reqUrl.includes(`/api/sngs/${UUID_WAITING}`)) return json(MOCK_SNGS[0])
    if (reqUrl.includes('/api/sngs') && method === 'GET') return json(MOCK_SNGS)
    if (reqUrl.includes(`/api/chess/${CHESS_MATCH_ID}/moves`)) {
      return json({ pgn: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. Qh5 Nf6 5. Qxf7#' })
    }
    if (reqUrl.includes(`/api/chess/${CHESS_MATCH_ID}`)) return json(chessMatchInfo)
    if (reqUrl.endsWith('/api/chess') && method === 'GET') return json(MOCK_CHESS_LIST)
    if (reqUrl.includes('/api/game-history')) return json([])
    return json({ ok: true })
  })

  // Mock WebSocket (/poker/ws) for full in-game Poker & Chess control
  let activeWs = null
  await page.routeWebSocket('**/poker/ws', (ws) => {
    activeWs = ws
    ws.onMessage((raw) => {
      try {
        const msg = JSON.parse(String(raw))
        wsSent.push(msg)
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }))
          return
        }
        if (msg.type === 'auth') {
          ws.send(JSON.stringify({
            type: 'ready',
            tables: pokerView ? [UUID_TABLE] : [],
            names: MOCK_NAMES,
          }))
          if (pokerView) {
            ws.send(JSON.stringify({ type: 'state', tableId: UUID_TABLE, seq: 1, view: pokerView }))
            ws.send(JSON.stringify({ type: 'event', tableId: UUID_TABLE, seq: 2, event: { seq: 2, type: 'hand_start', payload: { handNumber: pokerView.handNumber }, at: Date.now() } }))
            ws.send(JSON.stringify({ type: 'event', tableId: UUID_TABLE, seq: 3, event: { seq: 3, type: 'action', userId: 'usr_ada', payload: { action: 'call', amount: 50 }, at: Date.now() } }))
            if (scene.id === 'poker-result' || scene.id === 'poker-hand-history') {
              ws.send(JSON.stringify({ type: 'finished', tableId: UUID_TABLE, placements: pokerView.finishPlacements }))
            }
          }
          if (chessWire) {
            ws.send(JSON.stringify({ type: 'chess_state', matchId: CHESS_MATCH_ID, seq: 1, view: chessWire }))
          }
        }
      } catch {
        // ignore
      }
    })
  })

  const extraShots = []
  const interactions = []
  const vpDir = path.join(outDir, vpName)
  fs.mkdirSync(vpDir, { recursive: true })

  try {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 })

    // Scene-specific navigation & interactive verification
    if (scene.id === 'connect') {
      await page.getByRole('button', { name: /Free.*Join/i }).first().waitFor({ timeout: 30_000 })
      await page.getByRole('button', { name: /Free.*Join/i }).first().click()
      await page.getByRole('button', { name: /Look around/i }).waitFor({ timeout: 10_000 })
      await page.waitForTimeout(600)
    } else if (scene.id === 'lobby-poker') {
      await page.getByRole('button', { name: /New table/i }).waitFor({ timeout: 30_000 })
      await page.waitForTimeout(800)
    } else if (scene.id === 'lobby-poker-create') {
      await page.getByRole('button', { name: /New table/i }).waitFor({ timeout: 30_000 })
      await page.getByRole('button', { name: /New table/i }).click()
      await page.waitForTimeout(500)
    } else if (scene.id === 'lobby-chess') {
      await page.getByRole('button', { name: 'Chess' }).waitFor({ timeout: 30_000 })
      await page.getByRole('button', { name: 'Chess' }).click()
      await page.waitForTimeout(700)
    } else if (scene.id === 'lobby-chess-create') {
      await page.getByRole('button', { name: 'Chess' }).waitFor({ timeout: 30_000 })
      await page.getByRole('button', { name: 'Chess' }).click()
      await page.getByRole('button', { name: /New match/i }).waitFor({ timeout: 10_000 })
      await page.getByRole('button', { name: /New match/i }).click()
      await page.waitForTimeout(500)
    } else if (scene.id === 'poker-waiting') {
      await page.getByRole('button', { name: /1.*ATOM/i }).first().waitFor({ timeout: 12_000 })
      await page.getByRole('button', { name: /1.*ATOM/i }).first().click()
      await page.getByText(/Prize pool/i).waitFor({ timeout: 10_000 })
      await page.waitForTimeout(600)
    } else if (scene.id === 'chess-waiting') {
      await page.getByRole('button', { name: /Cancel match/i }).waitFor({ timeout: 15_000 })
      await page.waitForTimeout(500)
    } else if (scene.id === 'profile-settings') {
      await page.getByRole('button', { name: /Profile:/i }).waitFor({ timeout: 12_000 })
      await page.getByRole('button', { name: /Profile:/i }).click()
      await page.getByText(/Support MEOW/i).waitFor({ timeout: 10_000 })
      await page.waitForTimeout(600)
    } else if (scene.id === 'poker-preflop-acting') {
      await page.locator('[data-testid="action-raise"], [data-testid="table-3d"]').first().waitFor({ timeout: 45_000 })
      await page.waitForTimeout(1100)
    } else if (scene.id === 'poker-raise-sizer') {
      await page.locator('[data-testid="action-raise"]').waitFor({ timeout: 45_000 })
      await page.waitForTimeout(900)
      await page.locator('[data-testid="action-raise"]').click()
      await page.locator('.poker-slider').waitFor({ timeout: 8_000 })
      await page.waitForTimeout(450)
      interactions.push('opened-raise-sizer')
    } else if (scene.id === 'poker-flop-pot-timer' || scene.id === 'poker-river-allin' || scene.id === 'poker-showdown') {
      await page.locator('[data-testid="table-3d"], [data-testid="seat"]').first().waitFor({ timeout: 45_000 })
      await page.waitForTimeout(1200)
    } else if (scene.id === 'poker-menu-log-vote') {
      await page.locator('button[aria-label="Table menu"]').waitFor({ timeout: 45_000 })
      await page.waitForTimeout(900)
      await page.locator('button[aria-label="Table menu"]').click()
      await page.locator('[data-testid="log-button"]').waitFor({ timeout: 8_000 })
      await page.waitForTimeout(300)
      const menuPath = path.join(vpDir, `${scene.id}-01-menu.png`)
      await page.screenshot({ path: menuPath, fullPage: false })
      extraShots.push(menuPath)
      interactions.push('opened-table-menu')

      await page.locator('[data-testid="log-button"]').click()
      await page.waitForTimeout(300)
      const logPath = path.join(vpDir, `${scene.id}-02-log.png`)
      await page.screenshot({ path: logPath, fullPage: false })
      extraShots.push(logPath)
      interactions.push('opened-hand-log')

      // Trigger VoteEndModal over mocked WebSocket
      if (activeWs) {
        activeWs.send(JSON.stringify({
          type: 'vote_end_proposed',
          tableId: UUID_TABLE,
          proposerId: 'usr_ada',
          payoutPreview: [
            { userId: 'usr_hero', chips: 3200, payoutUatom: '3200000' },
            { userId: 'usr_ada', chips: 2800, payoutUatom: '2800000' },
          ],
        }))
        await page.waitForTimeout(400)
        interactions.push('opened-vote-end-modal')
      }
    } else if (scene.id === 'poker-result') {
      await page.locator('[data-screen="result"]').first().waitFor({ timeout: 15_000 })
      await page.waitForTimeout(700)
    } else if (scene.id === 'poker-hand-history') {
      await page.locator('[data-screen="result"]').first().waitFor({ timeout: 15_000 })
      await page.getByRole('button', { name: /Hand history/i }).click()
      await page.locator('[data-screen="hand-history"]').first().waitFor({ timeout: 10_000 })
      await page.waitForTimeout(600)
    } else if (scene.id === 'chess-3d-opening') {
      await page.locator('[data-screen="chess"] canvas, [data-screen="chess"] .lg-board, [data-screen="chess"] .cb-board').first().waitFor({ timeout: 45_000 })
      await page.waitForTimeout(1200)
    } else if (scene.id === 'chess-3d-midgame-check') {
      await page.locator('[data-screen="chess"] canvas, [data-screen="chess"] .lg-board, [data-screen="chess"] .cb-board').first().waitFor({ timeout: 45_000 })
      await page.waitForTimeout(1200)
    } else if (scene.id === 'chess-3d-black-pov') {
      await page.locator('[data-screen="chess"] canvas, [data-screen="chess"] .lg-board, [data-screen="chess"] .cb-board').first().waitFor({ timeout: 45_000 })
      await page.waitForTimeout(1200)
      const mainPath = path.join(vpDir, `${scene.id}-01-board.png`)
      await page.screenshot({ path: mainPath, fullPage: false, timeout: 60_000 })
      extraShots.push(mainPath)
      // Test interactive resign confirmation bar
      const resignBtn = page.getByRole('button', { name: /Resign/i })
      if (await resignBtn.isVisible().catch(() => false)) {
        await resignBtn.click()
        await page.waitForTimeout(300)
        interactions.push('opened-resign-confirm')
      }
    } else if (scene.id === 'chess-result') {
      await page.locator('[data-screen="chess-result"]').first().waitFor({ timeout: 15_000 })
      await page.getByRole('button', { name: /View moves/i }).waitFor({ timeout: 10_000 })
      await page.getByRole('button', { name: /View moves/i }).click()
      await page.waitForTimeout(500)
      interactions.push('expanded-pgn-moves')
    }

    // Run automated DOM/geometry/WebGL audit
    const audit = await inspectPage(page, scene.id, vpMeta)

    // Capture primary PNG screenshot
    const shotPath = path.join(vpDir, `${scene.id}.png`)
    await page.screenshot({ path: shotPath, fullPage: false, timeout: 60_000 })

    // Verify interactive action send on poker-preflop-acting (after clean screenshot)
    if (scene.id === 'poker-preflop-acting') {
      const callBtn = page.locator('[data-testid="action-call"]')
      if (await callBtn.isVisible().catch(() => false)) {
        await callBtn.click()
        await page.waitForTimeout(250)
        const sentAction = wsSent.some((m) => m.type === 'action' && m.action === 'call')
        interactions.push(sentAction ? 'ws-call-action-sent' : 'ws-call-action-MISSING')
      }
    }

    const fails = []
    const warns = []
    if (pageErrors.length) fails.push(`pageErrors(${pageErrors.length})`)
    if (audit.docOverflowX > 1) fails.push(`overflowX(${audit.docOverflowX}px)`)
    if (audit.forbiddenMatch) fails.push(`forbiddenText(${audit.forbiddenMatch})`)
    if (audit.overlaps.length) fails.push(`overlaps(${audit.overlaps.length})`)
    if (audit.clipped.length) warns.push(`clipped(${audit.clipped.length})`)
    if (audit.tinyTouchTargets.length) warns.push(`tinyTouchTargets(${audit.tinyTouchTargets.length})`)
    if (webglOn && (scene.group === 'poker' || scene.group === 'chess') && !scene.id.includes('result') && !scene.id.includes('history')) {
      if (audit.canvases.length === 0 || audit.canvases.every((c) => c.w < 50 || c.h < 50)) {
        fails.push('missing-3d-canvas')
      }
    }
    if (consoleErrors.length) warns.push(`consoleErrors(${consoleErrors.length})`)

    return {
      sceneId: scene.id,
      group: scene.group,
      viewport: vpName,
      severity: fails.length ? 'fail' : warns.length ? 'warn' : 'pass',
      fails,
      warns,
      screenshot: shotPath,
      extraShots,
      interactions,
      wsSentCount: wsSent.length,
      pageErrors,
      consoleErrors,
      audit,
    }
  } catch (err) {
    const errShot = path.join(vpDir, `${scene.id}-ERROR.png`)
    await page.screenshot({ path: errShot, fullPage: false }).catch(() => {})
    return {
      sceneId: scene.id,
      group: scene.group,
      viewport: vpName,
      severity: 'fail',
      fails: [`exception: ${err instanceof Error ? err.message : String(err)}`],
      warns: [],
      screenshot: errShot,
      extraShots,
      interactions,
      wsSentCount: wsSent.length,
      pageErrors,
      consoleErrors,
      audit: null,
    }
  } finally {
    await context.close()
  }
}

// ---- Real Unmocked Live Probe ----

async function runLiveProbe(browser, liveUrl, outDir) {
  const origin = new URL(liveUrl).origin
  const probe = { url: liveUrl, checkedAt: new Date().toISOString(), endpoints: {}, bundleAssets: [], pageErrors: [], consoleErrors: [] }

  for (const ep of ['/poker/health', '/poker/api/config', '/poker/api/sngs', '/poker/api/chess']) {
    try {
      const res = await fetch(`${origin}${ep}`)
      const text = await res.text()
      let body = text
      try { body = JSON.parse(text) } catch { /* text */ }
      probe.endpoints[ep] = { status: res.status, ok: res.ok, body: ep === '/poker/health' || ep === '/poker/api/config' ? body : { count: Array.isArray(body) ? body.length : null } }
    } catch (err) {
      probe.endpoints[ep] = { status: 0, ok: false, error: String(err) }
    }
  }

  // Capture live HTML SHA-256 + asset fingerprints (so automated routines detect new deploys reliably)
  try {
    const htmlRes = await fetch(liveUrl)
    const html = await htmlRes.text()
    probe.lastModified = htmlRes.headers.get('last-modified')
    probe.htmlSha256 = crypto.createHash('sha256').update(html).digest('hex').slice(0, 16)
    probe.bundleAssets = [...new Set([...html.matchAll(/assets\/[A-Za-z0-9._-]+/g)].map((m) => m[0]))]
  } catch (err) {
    probe.htmlError = String(err)
  }

  // Open real live page (unmocked) on mobile-keplr to verify live landing renders cleanly
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => probe.pageErrors.push(String(e)))
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const txt = m.text()
    if (txt.includes("Content Security Policy directive 'frame-ancestors' is ignored when delivered via a <meta>")) return
    probe.consoleErrors.push(txt)
  })
  try {
    await page.goto(liveUrl, { waitUntil: 'networkidle', timeout: 20_000 })
    await page.waitForTimeout(900)
    const shotPath = path.join(outDir, 'live-unmocked-mobile.png')
    await page.screenshot({ path: shotPath, fullPage: false, timeout: 60_000 })
    probe.screenshot = shotPath
    probe.audit = await inspectPage(page, 'live-unmocked', VIEWPORTS['mobile-keplr'])
  } catch (err) {
    probe.navigationError = String(err)
  } finally {
    await ctx.close()
  }

  return probe
}

// ---- CLI Argument Parser ----

function parseArgs(argv) {
  const args = {
    target: 'live',
    url: LIVE_URL,
    dist: path.join(REPO_ROOT, 'apps/miniapp/dist'),
    viewports: ['mobile-keplr', 'desktop'],
    scenes: 'all',
    out: '',
    webgl: true,
    concurrency: 1,
    dpr: 0,
    liveProbe: true,
    list: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--list') args.list = true
    else if (a === '--target') args.target = argv[++i]
    else if (a === '--url') args.url = argv[++i]
    else if (a === '--dist') args.dist = path.resolve(argv[++i])
    else if (a === '--viewports') {
      const val = argv[++i]
      args.viewports = val === 'all' ? Object.keys(VIEWPORTS) : val.split(',').map((s) => s.trim()).filter(Boolean)
    } else if (a === '--scenes') args.scenes = argv[++i]
    else if (a === '--out') args.out = path.resolve(argv[++i])
    else if (a === '--webgl') args.webgl = argv[++i] !== 'off'
    else if (a === '--concurrency') args.concurrency = Math.max(1, Math.min(4, parseInt(argv[++i], 10) || 1))
    else if (a === '--dpr') args.dpr = Math.max(1, Math.min(3, parseInt(argv[++i], 10) || 1))
    else if (a === '--no-live-probe') args.liveProbe = false
  }
  if (!args.out) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    args.out = path.join('/var/lib/openbot/OpenBot/Shared/meow-ui-audit', stamp)
  }
  return args
}

function selectScenes(spec) {
  if (!spec || spec === 'all') return SCENES
  const parts = spec.split(',').map((s) => s.trim()).filter(Boolean)
  const out = []
  const seen = new Set()
  for (const p of parts) {
    for (const sc of SCENES) {
      if ((sc.id === p || sc.group === p) && !seen.has(sc.id)) {
        seen.add(sc.id)
        out.push(sc)
      }
    }
  }
  return out
}

function buildSummaryMarkdown(report) {
  const lines = [
    `# MEOW UI Inspection Report`,
    ``,
    `- **Target:** \`${report.target}\` (\`${report.baseUrl}\`)`,
    `- **Timestamp:** \`${report.timestamp}\``,
    `- **WebGL 3D:** \`${report.webgl ? 'enabled (SwiftShader)' : 'disabled (2D fallback)'}\``,
    `- **Totals:** ${report.totals.pass} pass, ${report.totals.warn} warn, ${report.totals.fail} fail (${report.totals.total} checks)`,
    ``,
  ]

  if (report.liveProbe) {
    const lp = report.liveProbe
    const health = lp.endpoints['/poker/health']?.body
    lines.push(`## Live Probe`)
    lines.push(`- **Last-Modified:** \`${lp.lastModified || 'unknown'}\``)
    lines.push(`- **HTML Fingerprint:** \`${lp.htmlSha256 || 'unknown'}\``)
    lines.push(`- **Bundle Assets:** \`${(lp.bundleAssets || []).join(', ') || 'none'}\``)
    lines.push(`- **Health:** \`status=${lp.endpoints['/poker/health']?.status}\`, \`wallet.ready=${health?.wallet?.ready ?? 'n/a'}\``)
    lines.push(`- **Live Screenshot:** \`${lp.screenshot || 'none'}\``)
    lines.push(``)
  }

  lines.push(`## Scene Matrix`)
  lines.push(`| Viewport | Scene | Status | Findings | Screenshot |`)
  lines.push(`| --- | --- | --- | --- | --- |`)
  for (const r of report.results) {
    const notes = [...r.fails, ...r.warns].join('; ') || 'clean'
    lines.push(`| ${r.viewport} | \`${r.sceneId}\` | **${r.severity.toUpperCase()}** | ${notes} | \`${r.screenshot}\` |`)
  }
  lines.push(``)

  const issues = report.results.filter((r) => r.severity !== 'pass')
  if (issues.length) {
    lines.push(`## Detailed Findings`)
    for (const r of issues) {
      lines.push(`### ${r.viewport} / ${r.sceneId} (${r.severity.toUpperCase()})`)
      lines.push(`- Screenshot: \`${r.screenshot}\``)
      if (r.fails.length) lines.push(`- Fails: ${r.fails.join(', ')}`)
      if (r.warns.length) lines.push(`- Warns: ${r.warns.join(', ')}`)
      if (r.audit?.overlaps?.length) {
        for (const o of r.audit.overlaps) {
          lines.push(`- Overlap [${o.kind}]: \`${o.a}\` vs \`${o.b}\` (${o.w}x${o.h}px, ${o.pct}%)`)
        }
      }
      if (r.audit?.clipped?.length) {
        for (const c of r.audit.clipped.slice(0, 6)) {
          lines.push(`- Clipped [${c.edges.join(',')}]: \`${c.el}\` rect=${JSON.stringify(c.rect)}`)
        }
      }
      lines.push(``)
    }
  }
  return lines.join('\n')
}

// ---- Main ----

const args = parseArgs(process.argv.slice(2))

if (args.list) {
  console.log('Viewports:', Object.keys(VIEWPORTS).join(', '))
  console.log('Groups: lobby, poker, chess, all')
  console.log('Scenes:')
  for (const s of SCENES) console.log(`  - ${s.id} (${s.group}): ${s.description}`)
  process.exit(0)
}

const scenes = selectScenes(args.scenes)
if (scenes.length === 0) {
  console.error(`No matching scenes for --scenes "${args.scenes}". Use --list to see valid options.`)
  process.exit(2)
}
const vpNames = args.viewports.filter((v) => VIEWPORTS[v])
if (vpNames.length === 0) {
  console.error(`No matching viewports for --viewports. Valid: ${Object.keys(VIEWPORTS).join(', ')}`)
  process.exit(2)
}

fs.mkdirSync(args.out, { recursive: true })

let staticSrv = null
let baseUrl = args.url
if (args.target === 'dist') {
  staticSrv = await startStaticServer(args.dist)
  baseUrl = staticSrv.url
} else if (args.target === 'live') {
  baseUrl = LIVE_URL
}

const launchArgs = [
  '--no-sandbox',
  '--disable-dev-shm-usage',
  ...(args.webgl
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--disable-gpu', '--disable-webgl', '--disable-webgl2']),
]

const browser = await chromium.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: launchArgs,
})

try {
  let liveProbe = null
  if (args.target === 'live' && args.liveProbe) {
    liveProbe = await runLiveProbe(browser, LIVE_URL, args.out)
  }

  const jobs = []
  for (const vpName of vpNames) {
    const baseMeta = VIEWPORTS[vpName]
    const vpMeta = args.dpr ? { ...baseMeta, deviceScaleFactor: args.dpr } : baseMeta
    for (const scene of scenes) jobs.push({ vpName, vpMeta, scene })
  }

  const results = new Array(jobs.length)
  let nextIdx = 0
  let doneCount = 0
  const useAssetCache = args.target === 'live' || args.target === 'url'

  const worker = async () => {
    while (true) {
      const idx = nextIdx++
      if (idx >= jobs.length) return
      const { vpName, vpMeta, scene } = jobs[idx]
      const t0 = Date.now()
      const res = await runScene(browser, baseUrl, scene, vpName, vpMeta, args.out, args.webgl, useAssetCache)
      results[idx] = res
      doneCount++
      const dt = ((Date.now() - t0) / 1000).toFixed(1)
      const detail = [...res.fails, ...res.warns].join(', ') || 'clean'
      process.stderr.write(`[${doneCount}/${jobs.length}] ${vpName}/${scene.id} -> ${res.severity.toUpperCase()} (${dt}s) ${detail}\n`)
    }
  }

  await Promise.all(Array.from({ length: Math.min(args.concurrency, jobs.length) }, () => worker()))

  const totals = {
    total: results.length,
    pass: results.filter((r) => r.severity === 'pass').length,
    warn: results.filter((r) => r.severity === 'warn').length,
    fail: results.filter((r) => r.severity === 'fail').length,
  }

  const report = {
    ok: totals.fail === 0,
    target: args.target,
    baseUrl,
    webgl: args.webgl,
    timestamp: new Date().toISOString(),
    outDir: args.out,
    totals,
    liveProbe,
    results,
  }

  const reportPath = path.join(args.out, 'report.json')
  const summaryPath = path.join(args.out, 'summary.md')
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2))
  fs.writeFileSync(summaryPath, buildSummaryMarkdown(report))

  console.log(JSON.stringify({
    ok: report.ok,
    outDir: args.out,
    reportPath,
    summaryPath,
    totals,
    liveHtmlSha256: liveProbe?.htmlSha256 ?? null,
    liveAssets: liveProbe?.bundleAssets ?? null,
    fails: results.filter((r) => r.severity === 'fail').map((r) => ({ viewport: r.viewport, scene: r.sceneId, fails: r.fails, screenshot: r.screenshot })),
    warns: results.filter((r) => r.severity === 'warn').map((r) => ({ viewport: r.viewport, scene: r.sceneId, warns: r.warns, screenshot: r.screenshot })),
  }, null, 2))
} finally {
  await browser.close()
  if (staticSrv) staticSrv.server.close()
}
