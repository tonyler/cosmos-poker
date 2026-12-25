// The first-person poker table: you sit at the near edge, cats sit across.
// Plain three.js; a slow or software GPU only draws while something moves.
// The React layer on top owns
// all text and every decision; this file only shows where chips and cards go.
import * as THREE from 'three'
import { BRASS, CORAL, INK, IVORY, TEAL, canvasTexture, cardBack, chipEdge, chipTop, felt } from '../../../lounge/textures.js'
import type { Card } from '../../../types.js'
import { cardParts } from '../../ui/Card.js'
import { MS } from '../../../lib/motion.js'
import type { Cue } from '../director.js'
import { chipBreakdown, type ChipColor } from './push.js'
import { createCatKit, type Cat, type Mood } from './cat.js'
import { createBursts } from './fx.js'

export interface SceneSeat {
  id: string
  folded: boolean
  out: boolean
  allin: boolean
  acting: boolean
  winner: boolean
  bet: number
  /** Holding two face-down cards. */
  backs: boolean
}

export interface SceneModel {
  handKey: string
  bigBlind: number
  meId: string
  myStack: number
  myBet: number
  myTurn: boolean
  meAllin: boolean
  meWon: boolean
  /** Opponents, clockwise from me. */
  seats: SceneSeat[]
  board: Card[]
  /** Board cards that made the winning hand; empty until the result shows. */
  best: string[]
  pot: number
  awarded: boolean
}

export interface Screen { x: number; y: number }

export interface Layout {
  width: number
  height: number
  /** The table is framed between these two lines. */
  top: number
  bottom: number
  /** Where my chip stack should sit. */
  stack: Screen
}

export interface Anchors {
  seats: Record<string, Screen>
  chins: Record<string, Screen>
  bets: Record<string, Screen>
  /** A chip's radius on screen at each bet spot, so labels can sit against the pile. */
  chipR: Record<string, number>
  pot: Screen
  deck: Screen
  stack: Screen
  /** Screen box of the five community card places. */
  board: { left: number; right: number; top: number; bottom: number }
}

interface Events {
  onAnchors: (anchors: Anchors) => void
  onBonk: (userId: string, at: Screen) => void
  onSound: (sound: 'land' | 'bonk' | 'fidget') => void
  onLost: () => void
}

type Vec = THREE.Vector3
const v = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z)

const CARD_W = 0.76
const CARD_H = 1.07
// How far a winning board card rises.
const LIFT = 0.28
const CHIP_R = 0.2
const CHIP_H = 0.058
const SUITS = { s: '♠', h: '♥', d: '♦', c: '♣' } as const
const SUIT_INK = { s: '#0f0f14', h: '#c8102e', d: '#1257c9', c: '#08773a' } as const
const ANGLES: Record<number, number[]> = {
  1: [90], 2: [56, 124], 3: [34, 90, 146], 4: [16, 62, 118, 164], 5: [8, 47, 90, 133, 172],
}

const easeOut = (k: number) => 1 - (1 - k) ** 3
const easeInOut = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2)

/** Big rank, big suit: readable from across the table on a phone. */
function faceTexture(card: Card) {
  const { rank, suit } = cardParts(card)
  return canvasTexture(256, 360, (g, w, h) => {
    const paper = g.createLinearGradient(0, 0, w, h)
    paper.addColorStop(0, '#fffdf6'); paper.addColorStop(1, '#e6dccb')
    g.fillStyle = paper
    g.fillRect(0, 0, w, h)
    g.strokeStyle = '#c9973a'; g.lineWidth = 6; g.strokeRect(13, 13, w - 26, h - 26)
    g.fillStyle = SUIT_INK[suit]
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.font = '700 180px "Fredoka", system-ui, sans-serif'
    g.fillText(rank, w / 2, 112)
    g.font = '190px system-ui, sans-serif'
    g.fillText(`${SUITS[suit]}\uFE0E`, w / 2, 262)
  })
}

function roundedCard() {
  const w = CARD_W / 2, h = CARD_H / 2, r = 0.08
  const s = new THREE.Shape()
  s.moveTo(-w + r, -h)
  s.lineTo(w - r, -h)
  s.quadraticCurveTo(w, -h, w, -h + r)
  s.lineTo(w, h - r)
  s.quadraticCurveTo(w, h, w - r, h)
  s.lineTo(-w + r, h)
  s.quadraticCurveTo(-w, h, -w, h - r)
  s.lineTo(-w, -h + r)
  s.quadraticCurveTo(-w, -h, -w + r, -h)
  const geometry = new THREE.ShapeGeometry(s, 5)
  const uv = geometry.attributes.uv!
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / CARD_W + 0.5, uv.getY(i) / CARD_H + 0.5)
  geometry.rotateX(-Math.PI / 2)
  return geometry
}

interface Tween { start: number; duration: number; step: (k: number) => void; done?: () => void }

export function createTableScene(host: HTMLElement, options: { still: boolean } & Events) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
  const gl = renderer.getContext()
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER))
  // CPU rasterisers get a lighter picture: no shadows, 1x pixels, no idle fuss.
  const lite = /swiftshader|llvmpipe|software/i.test(name)
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
  renderer.setPixelRatio(lite ? 1 : Math.min(window.devicePixelRatio || 1, coarse ? 1.6 : 2))
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.shadowMap.enabled = !lite
  renderer.shadowMap.type = THREE.PCFShadowMap
  // Shadows are only redrawn when something moves, not on idle frames.
  renderer.shadowMap.autoUpdate = false
  const canvas = renderer.domElement
  canvas.setAttribute('aria-hidden', 'true')

  // Idle life is for real graphics chips, and is dropped if one struggles.
  let rich = !lite
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(36, 1, 0.5, 90)
  // One warm lamp above the table does the work and throws the shadows. The
  // rest is what a dim room gives back: soft bounce and a faint cool window.
  scene.add(new THREE.HemisphereLight(0x8a84a8, 0x08060a, 0.42))
  const lamp = new THREE.DirectionalLight(0xffdcae, 1.5)
  lamp.position.set(-4, 7.5, 2.5)
  lamp.castShadow = !lite
  lamp.shadow.mapSize.set(1024, 1024)
  Object.assign(lamp.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 2, far: 18 })
  lamp.shadow.bias = -0.0006
  lamp.shadow.normalBias = 0.02
  lamp.shadow.radius = 3
  const pool = new THREE.SpotLight(0xffd08a, 1.7, 0, Math.atan(5.2 / 9), 1, 0)
  pool.position.set(0, 9, 0.8)
  pool.target.position.set(0, 0, -0.4)
  const dusk = new THREE.DirectionalLight(0x7a5cff, 1.7)
  dusk.position.set(4, 3.5, -6)
  scene.add(lamp, pool, pool.target, dusk)

  const textures = new Set<THREE.Texture>()
  const keep = <T extends THREE.Texture>(t: T) => { textures.add(t); return t }
  const owned = new Set<{ dispose(): void }>()
  const own = <T extends { dispose(): void }>(thing: T) => { owned.add(thing); return thing }
  const standard = (p: THREE.MeshStandardMaterialParameters) => own(new THREE.MeshStandardMaterial({ roughness: 0.6, ...p }))
  const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], cast = true) => {
    const m = new THREE.Mesh(geometry, material)
    m.castShadow = cast
    m.receiveShadow = true
    return m
  }

  // ── Table ────────────────────────────────────────────────────────────────
  const size = { rx: 2.7, rz: 3.8 }
  const table = new THREE.Group()
  scene.add(table)
  const feltMaterial = standard({ map: keep(felt()), roughness: 0.95 })
  const wood = standard({ color: 0x1c1436, roughness: 0.16, metalness: 0.55 })
  const brass = standard({ color: BRASS, roughness: 0.18, metalness: 0.95, emissive: 0x3a2400 })
  const drum = own(new THREE.CylinderGeometry(1, 0.96, 0.34, 72))
  const top = mesh(drum, [wood, feltMaterial, wood], false)
  top.position.y = -0.17
  table.add(top)
  let rails: THREE.Mesh[] = []
  const rail = (grow: number, tube: number, y: number, material: THREE.Material) => {
    const points = Array.from({ length: 72 }, (_, i) => {
      const a = (i / 72) * Math.PI * 2
      return v(Math.cos(a) * (size.rx + grow), y, Math.sin(a) * (size.rz + grow))
    })
    const m = mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points, true), 144, tube, 10, true), material)
    table.add(m)
    return m
  }
  const shapeTable = () => {
    top.scale.set(size.rx, 1, size.rz)
    for (const m of rails) { table.remove(m); m.geometry.dispose() }
    rails = [rail(0.06, 0.17, -0.02, wood), rail(-0.12, 0.03, 0.03, brass)]
  }

  // ── Shared pieces ────────────────────────────────────────────────────────
  const chipGeometry = own(new THREE.CylinderGeometry(CHIP_R, CHIP_R, CHIP_H, 28))
  const chipLook = (base: string, accent: string) => {
    const face = standard({ map: keep(chipTop(base, accent)), roughness: 0.4 })
    return [standard({ map: keep(chipEdge(base, accent)), roughness: 0.4 }), face, face]
  }
  const chips: Record<ChipColor, THREE.Material[]> = {
    coral: chipLook(CORAL, IVORY), teal: chipLook(TEAL, IVORY), ink: chipLook(INK, BRASS), ivory: chipLook(IVORY, '#4a1f45'),
  }
  /** Columns of up to six chips. */
  const pile = (amount: number, bigBlind: number, cap = 16) => {
    const group = new THREE.Group()
    const colors = chipBreakdown(amount, bigBlind, cap)
    const columns = Math.ceil(colors.length / 6)
    colors.forEach((color, i) => {
      const column = Math.floor(i / 6)
      const chip = mesh(chipGeometry, chips[color])
      chip.position.set((column - (columns - 1) / 2) * CHIP_R * 2.15, CHIP_H / 2 + (i % 6) * (CHIP_H + 0.004), Math.sin(i * 7) * 0.014)
      chip.rotation.y = i * 1.7
      group.add(chip)
    })
    group.userData.amount = amount
    return group
  }

  const cardGeometry = own(roundedCard())
  const backMaterial = standard({ map: keep(cardBack()), roughness: 0.5 })
  const faces = new Map<Card, THREE.Texture>()
  /** The golden edge under a winning card. */
  const haloMaterial = own(new THREE.MeshBasicMaterial({ color: 0xb97a00 }))
  /** A card lying face up (rotation.z = π turns it face down). */
  const boardCard = (card: Card) => {
    let texture = faces.get(card)
    if (!texture) faces.set(card, (texture = keep(faceTexture(card))))
    const face = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.55, emissive: 0xffffff, emissiveMap: texture, emissiveIntensity: 0.07 })
    const group = new THREE.Group()
    const front = mesh(cardGeometry, face, false)
    front.position.y = 0.006
    const back = mesh(cardGeometry, backMaterial)
    back.rotation.z = Math.PI
    back.position.y = -0.006
    const halo = new THREE.Mesh(cardGeometry, haloMaterial)
    halo.scale.set(1.11, 1, 1.08)
    halo.position.y = -0.014
    halo.visible = false
    group.add(front, back, halo)
    group.userData.halo = halo
    group.userData.face = face
    return group
  }
  const backCard = () => {
    const group = new THREE.Group()
    const up = mesh(cardGeometry, backMaterial)
    const under = mesh(cardGeometry, backMaterial, false)
    under.rotation.z = Math.PI
    under.position.y = -0.008
    group.add(up, under)
    return group
  }

  const outlineMaterial = standard({ color: 0xe8c16e, transparent: true, opacity: 0.16, depthWrite: false })
  const outlines = Array.from({ length: 5 }, () => {
    const m = mesh(cardGeometry, outlineMaterial, false)
    table.add(m)
    return m
  })
  const deck = new THREE.Group()
  for (let i = 0; i < 6; i++) {
    const c = backCard()
    c.scale.setScalar(0.78)
    c.position.y = 0.012 + i * 0.016
    c.rotation.y = 0.25 + (i % 2) * 0.03
    deck.add(c)
  }
  table.add(deck)

  // ── Spots ────────────────────────────────────────────────────────────────
  // Nearer than the middle: the far bets and the pot need the room behind it.
  const boardZ = () => 0.08 * size.rz
  const boardSpot = (i: number) => v((i - 2) * (CARD_W + 0.085), 0.14, boardZ())
  const potSpot = () => v(0, 0, boardZ() - CARD_H / 2 - 0.72)
  const deckSpot = () => v(-size.rx * 0.6, 0, boardZ() - CARD_H - 0.45)
  const myBetSpot = () => v(0, 0, boardZ() + CARD_H / 2 + (size.rz - CARD_H) * 0.3)
  let myStackSpot = v(1.6, 0, 2.6)
  const seatAngle = (index: number, count: number) => THREE.MathUtils.degToRad((ANGLES[count] ?? ANGLES[5]!)[index] ?? 90)
  const seatSpot = (index: number, count: number) => {
    const a = seatAngle(index, count)
    return v(Math.cos(a) * (size.rx + 0.34), 0, -Math.sin(a) * (size.rz + 0.34))
  }
  const betSpot = (index: number, count: number) => {
    const seat = seatSpot(index, count)
    const spot = v(seat.x * 0.64, 0, seat.z * 0.64)
    // Side seats bet in front of the board, never on top of it.
    if (Math.abs(spot.z - boardZ()) < CARD_H / 2 + 0.35) spot.z = boardZ() + CARD_H / 2 + 0.55
    return spot
  }

  // ── Cats ─────────────────────────────────────────────────────────────────
  const kit = createCatKit(own)
  const gilt = standard({ color: 0xe0a93a, roughness: 0.35, metalness: 0.5 })
  const makeCat = (id: string): Cat => {
    const others = [...cats.values()]
    const cat = kit.make(id, { fur: new Set(others.map((c) => c.color)), look: new Set<string>(others.map((c) => c.look)) })
    // The two face-down cards it holds.
    for (const side of [-1, 1]) {
      const c = backCard()
      c.scale.setScalar(0.5)
      c.rotation.set(Math.PI / 2 - 0.22, side * -0.14, side * -0.14, 'YXZ')
      c.position.set(side * 0.13, side * 0.004, side * 0.012)
      cat.cards.add(c)
    }
    scene.add(cat.group)
    return cat
  }

  // ── Animation ────────────────────────────────────────────────────────────
  let tweens: Tween[] = []
  let frame = 0
  let dead = false
  let ready = false
  let dirty = true
  const render = () => {
    if (ready && !dead) renderer.render(scene, camera)
  }
  // While the cats are alive the loop keeps going, drawing idle life at about 24
  // frames a second. A device that can't keep up loses it, not the game.
  let drew = false
  let busy = false
  let previous = 0
  let drawn = 0
  let slow = { total: 0, frames: 0 }
  const tick = () => {
    frame = 0
    const now = performance.now()
    if (rich && drew) {
      slow.total += Math.min(120, now - previous)
      if (++slow.frames === 90) {
        if (slow.total / slow.frames > 40) rich = false
        slow = { total: 0, frames: 0 }
      }
    }
    previous = now
    const alive = rich && !options.still
    if (alive && !busy && !tweens.length && now - drawn < 40) {
      drew = false
      frame = requestAnimationFrame(tick)
      return
    }
    const current = tweens
    tweens = []
    for (const t of current) {
      if (now < t.start) { tweens.push(t); continue }
      const k = t.duration ? Math.min(1, (now - t.start) / t.duration) : 1
      t.step(k)
      if (k < 1) tweens.push(t)
      else t.done?.()
    }
    let moving = false
    for (const cat of cats.values()) moving = cat.step(now, alive) || moving
    if (dirty || moving || current.length) renderer.shadowMap.needsUpdate = true
    dirty = false
    render()
    drew = true
    drawn = now
    busy = tweens.length > 0 || moving
    if ((busy || (alive && cats.size)) && !frame) frame = requestAnimationFrame(tick)
  }
  const kick = () => {
    busy = dirty = true
    if (!frame && !dead) frame = requestAnimationFrame(tick)
  }
  const tween = (duration: number, step: Tween['step'], delay = 0, done?: () => void) => {
    if (options.still) { step(1); done?.(); kick(); return }
    tweens.push({ start: performance.now() + delay, duration, step, done })
    kick()
  }
  /** Run something later, on the same clock as the animations. */
  const after = (delay: number, run: () => void) => (delay > 0 && !options.still ? tween(0, () => {}, delay, run) : run())

  const discard = (object: THREE.Object3D) => {
    scene.remove(object)
    object.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material instanceof THREE.Material && !owned.has(child.material)) child.material.dispose()
    })
  }

  /** Move an object along a hop from where it is to `to`. */
  const hop = (object: THREE.Object3D, to: Vec, height: number, duration: number, delay = 0, done?: () => void, ease = easeInOut) => {
    let from: Vec | null = null
    tween(duration, (k) => {
      from ??= object.position.clone()
      const e = ease(k)
      object.position.lerpVectors(from, to, e)
      object.position.y += Math.sin(Math.PI * k) * height
    }, delay, done)
  }

  // ── State ────────────────────────────────────────────────────────────────
  const cats = new Map<string, Cat>()
  const bets = new Map<string, THREE.Group>()
  let model: SceneModel | null = null
  const bursts = createBursts(scene, (duration, step, delay, done) => tween(duration, step, delay, done), options.still)
  const GOLD = 0xc98212, RED = 0xc8384c
  let layout: Layout | null = null
  let board: THREE.Group[] = []
  let boardKeys: string[] = []
  let pot: THREE.Group | null = null
  let myStack: THREE.Group | null = null
  let staged: THREE.Group | null = null
  let committed: THREE.Group | null = null
  let ghost: THREE.Group | null = null
  const stagedRing = new THREE.Mesh(own(new THREE.TorusGeometry(0.55, 0.035, 8, 40)), gilt)
  stagedRing.rotation.x = Math.PI / 2
  stagedRing.visible = false
  scene.add(stagedRing)

  const project = (point: Vec): Screen => {
    const p = point.clone().project(camera)
    return { x: ((p.x + 1) / 2) * (layout?.width ?? 1), y: ((1 - p.y) / 2) * (layout?.height ?? 1) }
  }
  const ray = new THREE.Raycaster()
  const onPlane = (screen: Screen, y = 0) => {
    ray.setFromCamera(new THREE.Vector2((screen.x / layout!.width) * 2 - 1, 1 - (screen.y / layout!.height) * 2), camera)
    return ray.ray.intersectPlane(new THREE.Plane(v(0, 1, 0), -y), v()) ?? myBetSpot()
  }

  const anchors = () => {
    if (!model || !layout) return
    const count = model.seats.length
    const seats: Anchors['seats'] = {}
    const spots: Anchors['bets'] = {}
    const chins: Anchors['chins'] = {}
    model.seats.forEach((s, i) => {
      seats[s.id] = project(seatSpot(i, count).add(v(0, 1.52, 0)))
      chins[s.id] = project(seatSpot(i, count).add(v(0, 0.55, 0.3)))
      spots[s.id] = project(betSpot(i, count))
    })
    spots[model.meId] = project(myBetSpot())
    const corners = [-1, 1].flatMap((side) => [-1, 1].map((edge) => project(boardSpot(edge < 0 ? 0 : 4).add(v((edge * CARD_W) / 2, 0, (side * CARD_H) / 2)))))
    const xs = corners.map((c) => c.x)
    // The top counts a raised card too, so labels above the board never touch one.
    const raised = [0, 4].map((i) => project(boardSpot(i).add(v(0, LIFT, -CARD_H / 2))))
    const ys = [...corners, ...raised].map((c) => c.y)
    const board = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }
    const chipR: Anchors['chipR'] = {}
    model.seats.forEach((s, i) => {
      const at = s.id === model!.meId ? myBetSpot() : betSpot(i, count)
      chipR[s.id] = Math.abs(project(at.clone().setX(at.x + CHIP_R)).x - project(at).x)
    })
    options.onAnchors({ board, seats, chins, bets: spots, chipR, pot: project(potSpot()), deck: project(deckSpot()), stack: project(myStackSpot) })
  }

  /** Aim the camera, then scale and slide the picture so the whole table sits in its box. */
  const frameTable = () => {
    if (!layout) return
    const { width, height, top: upper, bottom } = layout
    const portrait = width / height < 1.05
    const count = model?.seats.length || 5
    camera.aspect = width / height
    size.rx = portrait ? 2.55 : 4.2
    size.rz = portrait ? 3.6 : 2.9
    let scale = 1
    let shift = { x: 0, y: 0 }
    for (let pass = 0; pass < 4; pass++) {
      camera.updateProjectionMatrix()
      camera.position.set(0, portrait ? 8.6 : 6, size.rz + (portrait ? 4.4 : 5.2))
      camera.lookAt(0, 0, -0.2)
      camera.updateMatrixWorld()
      const points = [v(-size.rx - 0.2, 0, 0), v(size.rx + 0.2, 0, 0), v(0, 0, size.rz), v(0, 0, -size.rz)]
      // Head tops, and each cat's full width, stay on screen.
      for (let i = 0; i < count; i++) points.push(seatSpot(i, count).add(v(0, 1.52, 0)), seatSpot(i, count).add(v(-0.55, 0.8, 0)), seatSpot(i, count).add(v(0.55, 0.8, 0)))
      const flat = points.map((p) => p.project(camera))
      const xs = flat.map((p) => ((p.x + 1) / 2) * width)
      const ys = flat.map((p) => ((1 - p.y) / 2) * height)
      const box = { l: Math.min(...xs), r: Math.max(...xs), t: Math.min(...ys), b: Math.max(...ys) }
      const wide = (width - 8) / (box.r - box.l)
      const tall = Math.max(80, bottom - upper) / (box.b - box.t)
      // Stretch the table towards the shape of the screen.
      if (pass < 3) {
        if (tall > wide) size.rz = Math.min(portrait ? 5.4 : 3.6, size.rz * (1 + (tall / wide - 1) * 0.8))
        else size.rx = Math.min(portrait ? 3.2 : 5.6, size.rx * (1 + (wide / tall - 1) * 0.8))
        continue
      }
      scale = Math.min(wide, tall)
      const cx = (box.l + box.r) / 2, cy = (box.t + box.b) / 2
      const ndc = { x: (cx / width) * 2 - 1, y: 1 - (cy / height) * 2 }
      const goal = { x: 0, y: 1 - ((upper + bottom) / 2 / height) * 2 }
      shift = { x: goal.x - ndc.x * scale, y: goal.y - ndc.y * scale }
    }
    camera.projectionMatrix.premultiply(new THREE.Matrix4().set(scale, 0, 0, shift.x, 0, scale, 0, shift.y, 0, 0, 1, 0, 0, 0, 0, 1))
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
    myStackSpot = onPlane(layout.stack)
    shapeTable()
  }

  const placeAll = () => {
    if (!model) return
    const count = model.seats.length
    model.seats.forEach((s, i) => {
      const cat = cats.get(s.id)
      if (!cat) return
      cat.home.copy(seatSpot(i, count))
      cat.group.position.copy(cat.home)
      // Face the middle of the table, leaning a little towards you.
      cat.group.rotation.y = Math.atan2(-cat.home.x, -cat.home.z + 2.6)
      cat.group.updateMatrixWorld()
      bets.get(s.id)?.position.copy(betSpot(i, count))
    })
    bets.get(model.meId)?.position.copy(myBetSpot())
    outlines.forEach((m, i) => m.position.copy(boardSpot(i)).setY(0.008))
    board.forEach((m, i) => m.position.copy(boardSpot(i)))
    pot?.position.copy(potSpot())
    deck.position.copy(deckSpot())
    myStack?.position.copy(myStackSpot)
    staged?.position.copy(myBetSpot())
    committed?.position.copy(myBetSpot())
    stagedRing.position.copy(myBetSpot()).setY(0.02)
  }

  const setBet = (id: string, amount: number, spot: Vec, delay: number, bigBlind: number) => {
    const old = bets.get(id)
    if (old?.userData.amount === amount) return
    if (!amount) {
      if (!old) return
      // Swept into the middle.
      bets.delete(id)
      hop(old, potSpot(), 0.25, MS.sweep, 0, () => discard(old))
      return
    }
    const next = pile(amount, bigBlind, 10)
    next.position.copy(spot)
    next.visible = delay <= 0 || options.still
    bets.set(id, next)
    scene.add(next)
    after(delay, () => {
      next.visible = true
      if (old) discard(old)
    })
  }

  /** Loose chips that fly and then disappear into wherever they were heading. */
  const fling = (amount: number, from: Vec, to: Vec, delay: number, duration: number, height: number, spin: boolean, bigBlind: number) => {
    if (options.still) return
    chipBreakdown(amount, bigBlind, 7).forEach((color, i) => {
      const chip = mesh(chipGeometry, chips[color])
      chip.position.copy(from)
      chip.visible = false
      scene.add(chip)
      const end = to.clone().add(v(Math.sin(i * 5) * 0.14, CHIP_H / 2 + i * 0.03, Math.cos(i * 3) * 0.14))
      tween(duration, (k) => {
        chip.visible = true
        chip.position.lerpVectors(from, end, easeInOut(k))
        chip.position.y += Math.sin(Math.PI * k) * height
        chip.rotation.x = spin ? k * Math.PI * 4 : Math.sin(Math.PI * k) * 0.4
      }, delay + i * 28, () => discard(chip))
    })
  }

  const shake = (delay: number) => {
    tween(420, (k) => { table.position.y = Math.sin(k * 40) * 0.05 * (1 - k) }, delay)
  }

  const handOf = (id: string): Vec => {
    if (id === model?.meId) return myStackSpot.clone().setY(0.3)
    const cat = cats.get(id)
    return cat ? cat.home.clone().multiplyScalar(0.86).setY(0.35) : v()
  }

  const update = (next: SceneModel, cue: Cue | null) => {
    if (dead) return
    const prev = model
    const newHand = !prev || prev.handKey !== next.handKey
    const reframe = !prev || prev.seats.length !== next.seats.length
    model = next

    for (const [id, cat] of cats) {
      if (!next.seats.some((s) => s.id === id)) {
        discard(cat.group)
        cats.delete(id)
      }
    }
    for (const s of next.seats) if (!cats.has(s.id)) cats.set(s.id, makeCat(s.id))
    if (reframe) frameTable()
    placeAll()

    // Heads turn towards whoever is playing; on my turn they all look at me.
    const actor = next.seats.find((s) => s.acting)

    // Cards in the cats' paws.
    next.seats.forEach((s) => {
      const cat = cats.get(s.id)!
      const mood: Mood = s.winner ? 'winner' : s.folded || s.out ? 'folded' : s.allin ? 'allin' : s.acting ? 'turn' : 'calm'
      cat.mood(mood)
      cat.ring.visible = s.acting || s.winner
      const focus = s.winner || s.acting ? camera.position : actor ? cats.get(actor.id)!.home : camera.position
      const local = cat.group.worldToLocal(focus.clone().setY(1))
      cat.turnHead(THREE.MathUtils.clamp(Math.atan2(local.x, local.z), -0.62, 0.62))
      const before = prev?.seats.find((p) => p.id === s.id)
      if (s.allin && before && !before.allin) {
        const at = betSpot(next.seats.indexOf(s), next.seats.length)
        bursts.shockwave(at, RED, cue?.bet[s.id] ?? 0)
      }
      if (s.winner && !before?.winner && !options.still) {
        const delay = cue?.potLeave ?? 0
        cat.cheer(performance.now() + delay)
        bursts.confetti(cat.home.clone().multiplyScalar(0.93).setY(1.5), delay + 250)
      }
      const dealt = cue?.newHand ? cue.holeCards[s.id] : undefined
      if (s.backs && (!cat.hadCards || (newHand && dealt))) {
        cat.cards.visible = true
        cat.cards.children.forEach((card, i) => {
          const home = v((i ? 1 : -1) * 0.13, (i ? 1 : -1) * 0.004, (i ? 1 : -1) * 0.012)
          if (!dealt) { card.position.copy(home); card.visible = true; return }
          scene.updateMatrixWorld()
          const from = cat.cards.worldToLocal(deckSpot().setY(0.2))
          card.visible = false
          tween(MS.dealFlight, (k) => {
            card.visible = true
            card.position.lerpVectors(from, home, easeOut(k))
            card.position.y += Math.sin(Math.PI * k) * 0.5
          }, dealt[i])
        })
      } else if (!s.backs && cat.hadCards) {
        // Mucked: the cards slide towards the middle and go.
        scene.updateMatrixWorld()
        const to = cat.cards.worldToLocal(v(0, 0.05, boardZ()))
        cat.cards.children.forEach((card) => {
          const from = card.position.clone()
          tween(320, (k) => { card.position.lerpVectors(from, to, easeInOut(k) * 0.55) }, 0, () => {
            card.visible = false
            card.position.copy(from)
          })
        })
      } else if (!s.backs) {
        cat.cards.visible = false
      }
      cat.hadCards = s.backs
    })

    // Board: dealt from the deck face down, then turned over.
    const keys = next.board.map((c, i) => `${next.handKey}:${i}:${c}`)
    board = board.filter((card, i) => {
      if (keys[i] === boardKeys[i]) return true
      discard(card)
      return false
    })
    for (let i = board.length; i < next.board.length; i++) {
      const card = boardCard(next.board[i]!)
      card.position.copy(boardSpot(i))
      card.rotation.x = 0.34
      board[i] = card
      scene.add(card)
      const flip = cue?.board[i]
      if (flip !== undefined && !options.still) {
        card.visible = false
        const lands = Math.max(0, flip - MS.dealFlight)
        const to = boardSpot(i)
        tween(MS.dealFlight, (k) => {
          card.visible = true
          card.position.lerpVectors(deckSpot().setY(0.2), to, easeOut(k))
          card.position.y += Math.sin(Math.PI * k) * 0.45
          card.rotation.z = Math.PI
          card.rotation.x = 0.34 * k
        }, lands)
        tween(MS.flip, (k) => {
          card.rotation.z = Math.PI * (1 - easeInOut(k))
          card.position.y = to.y + Math.sin(Math.PI * k) * 0.55
        }, flip)
      }
    }
    boardKeys = keys

    // The winning five lift; the rest fade back.
    board.forEach((card, i) => {
      const lit = next.best.includes(next.board[i]!)
      const face = card.userData.face as THREE.MeshStandardMaterial
      const halo = card.userData.halo as THREE.Mesh
      after(next.best.length ? (cue?.highlight ?? 0) : 0, () => {
        halo.visible = lit
        face.color.setScalar(next.best.length && !lit ? 0.3 : 0.8)
        face.emissiveIntensity = next.best.length && !lit ? 0.01 : 0.07
        card.position.y = boardSpot(i).y + (lit ? LIFT : 0)
      })
    })

    if (next.meAllin && prev && !prev.meAllin) {
      bursts.shockwave(myBetSpot(), RED, cue?.bet[next.meId] ?? 0)
    }
    if (next.meWon && !prev?.meWon) {
      const delay = cue?.potLeave ?? 0
      bursts.confetti(myStackSpot.clone().setY(0.4), delay + 250)
      bursts.sparks(myStackSpot.clone().setY(0.3), delay + 500, 18)
    }

    // My stack is what I have left.
    if (myStack?.userData.amount !== next.myStack) {
      if (myStack) discard(myStack)
      myStack = next.myStack ? pile(next.myStack, next.bigBlind, 18) : null
      if (myStack) { myStack.position.copy(myStackSpot); scene.add(myStack) }
    }

    // Chips the server says are moving.
    const count = next.seats.length
    const target = (a: Cue['flights'][number]['to']) =>
      a.at === 'pot' ? potSpot()
        : a.at === 'seat' ? handOf(a.userId)
          : a.at === 'deck' ? deckSpot()
            : a.userId === next.meId ? myBetSpot() : betSpot(next.seats.findIndex((s) => s.id === a.userId), count)
    for (const f of cue?.flights ?? []) {
      if (f.kind !== 'chips') continue
      const mine = f.from.at === 'seat' && f.from.userId === next.meId
      // My pushed chips are already on the felt.
      if (mine && committed) continue
      const allin = f.from.at === 'seat' && (next.seats.find((s) => s.id === (f.from as { userId: string }).userId)?.allin ?? false)
      const award = f.from.at === 'pot'
      fling(f.amount ?? 1, target(f.from), target(f.to), f.delay, f.duration + (allin ? 180 : 0), allin ? 1.9 : award ? 0.9 : 0.45, allin, next.bigBlind)
      if (allin) shake(f.delay + f.duration + 180)
    }
    if (committed) {
      discard(committed)
      committed = null
      cue = cue && { ...cue, bet: { ...cue.bet, [next.meId]: 0 } }
    }

    next.seats.forEach((s, i) => setBet(s.id, s.bet, betSpot(i, count), cue?.bet[s.id] ?? 0, next.bigBlind))
    setBet(next.meId, next.myBet, myBetSpot(), cue?.bet[next.meId] ?? 0, next.bigBlind)
    for (const [id, stack] of bets) {
      if (id !== next.meId && !next.seats.some((s) => s.id === id)) { discard(stack); bets.delete(id) }
    }

    // The pot.
    const showPot = () => {
      if (pot?.userData.amount !== next.pot) {
        if (pot) discard(pot)
        pot = next.pot > 0 ? pile(next.pot, next.bigBlind, 18) : null
        if (pot) { pot.position.copy(potSpot()); scene.add(pot) }
      }
    }
    if (next.awarded) after(cue?.potLeave ?? 0, () => { if (pot) discard(pot); pot = null })
    else after(cue?.potCount ?? 0, showPot)

    anchors()
    kick()
  }

  // ── My chips ─────────────────────────────────────────────────────────────
  const clear = (object: THREE.Group | null) => { if (object) discard(object) }

  const api = {
    lite,
    update,
    resize(next: Layout) {
      if (dead || !next.width || !next.height) return
      layout = next
      renderer.setSize(next.width, next.height, false)
      frameTable()
      ready = true
      placeAll()
      anchors()
      kick()
    },
    /** The handful under the finger while dragging. */
    drag(screen: Screen | null, amount = 0) {
      if (dead || !model || !layout) return
      if (!screen) { clear(ghost); ghost = null; kick(); return }
      if (ghost?.userData.amount !== amount) {
        clear(ghost)
        ghost = pile(amount, model.bigBlind)
        scene.add(ghost)
      }
      ghost.position.copy(onPlane(screen, 0.35))
      kick()
    },
    /** Throw the chips to the betting spot. A hard throw may bonk someone on the way. */
    throwChips(amount: number, from: Screen, power: number) {
      if (dead || !model || !layout) return
      clear(ghost); ghost = null
      clear(staged)
      const start = onPlane(from, 0.35)
      const end = myBetSpot()
      const group = pile(amount, model.bigBlind)
      staged = group
      group.position.copy(end)
      scene.add(group)
      stagedRing.position.copy(end).setY(0.02)
      stagedRing.visible = false

      let victim: { id: string; cat: Cat; x: number } | null = null
      if (power > 0.62 && !options.still) {
        for (const s of model.seats) {
          if (s.folded || s.out) continue
          const cat = cats.get(s.id)!
          const x = Math.abs(project(cat.home.clone().setY(1)).x - from.x)
          if (!victim || x < victim.x) victim = { id: s.id, cat, x }
        }
      }
      const columns = group.children.map((chip) => chip.position.clone())
      group.children.forEach((chip, i) => {
        const rest = columns[i]!
        const origin = start.clone().sub(end).add(v(Math.sin(i * 9) * 0.1, i * 0.04, 0))
        const settle = () => {
          chip.position.copy(rest)
          chip.rotation.x = 0
          if (i === group.children.length - 1 && staged === group) {
            stagedRing.visible = true
            bursts.sparks(end.clone().setY(0.12), 0, power > 0.3 ? 12 : 6, 0.8)
            bursts.shockwave(end, GOLD, 0, 0.5 + power)
            options.onSound('land')
          }
        }
        if (options.still) { settle(); return }
        chip.position.copy(origin)
        const delay = i * (power > 0.3 ? 32 : 14)
        if (victim) {
          const head = victim.cat.home.clone().setY(1.05).sub(end).add(v(Math.sin(i * 3) * 0.2, Math.cos(i * 5) * 0.12, 0.3))
          const bounce = v(rest.x + Math.sin(i * 2.3) * 0.7, rest.y, rest.z - 0.9 - (i % 3) * 0.22)
          const { id, cat } = victim
          hop(chip, head, 1.2, 380, delay, () => {
            if (i === 0) {
              cat.bonk(performance.now())
              bursts.sparks(cat.home.clone().multiplyScalar(0.95).setY(1.45), 0, 14, 1.4)
              options.onSound('bonk')
              options.onBonk(id, project(cat.home.clone().setY(1.3)))
            }
            // Off the head, onto the felt, two little skips home.
            hop(chip, bounce, 0.7, 330, 0, () => {
              hop(chip, rest, 0.42, 300, 0, () => hop(chip, rest.clone(), 0.12, 160, 0, settle), (k) => k)
            }, (k) => k)
          }, (k) => k)
          tween(1100, (k) => { chip.rotation.x = k * Math.PI * 6 }, delay)
        } else if (power > 0.3) {
          hop(chip, rest, 0.6 + power * 2.2, 420 + power * 240, delay, () => hop(chip, rest.clone(), 0.2 * power, 200, 0, settle), (k) => k)
          tween(420 + power * 240, (k) => { chip.rotation.x = k * Math.PI * (2 + Math.round(power * 2) * 2) }, delay)
        } else {
          hop(chip, rest, 0, 460, delay, settle, easeOut)
        }
      })
      kick()
    },
    /** Show the chips waiting for a yes (or take them back with 0). */
    stage(amount: number) {
      if (dead || !model) return
      if (!amount) {
        const gone = staged
        staged = null
        stagedRing.visible = false
        if (gone) hop(gone, myStackSpot.clone(), 0.5, 280, 0, () => discard(gone))
        kick()
        return
      }
      if (staged?.userData.amount === amount) return
      clear(staged)
      staged = pile(amount, model.bigBlind)
      staged.position.copy(myBetSpot())
      scene.add(staged)
      stagedRing.position.copy(myBetSpot()).setY(0.02)
      stagedRing.visible = true
      kick()
    },
    /** The player said yes: the chips stay put until the server answers. */
    commit() {
      if (!staged) return
      clear(committed)
      committed = staged
      staged = null
      stagedRing.visible = false
      kick()
    },
    /** The server said no, or nothing came of it. */
    release() {
      clear(committed)
      committed = null
      kick()
    },
    fidget() {
      if (!myStack || options.still) return
      options.onSound('fidget')
      myStack.children.forEach((chip, i) => {
        const home = chip.position.clone()
        hop(chip, home, 0.12 + (i % 6) * 0.05, 300, (i % 6) * 36, () => chip.position.copy(home))
        tween(300, (k) => { chip.rotation.y = i * 1.7 + k * Math.PI }, (i % 6) * 36)
      })
    },
    dispose() {
      dead = true
      cancelAnimationFrame(frame)
      tweens = []
      canvas.removeEventListener('webglcontextlost', lost)
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) for (const material of [object.material].flat()) material.dispose()
      })
      for (const m of rails) m.geometry.dispose()
      owned.forEach((thing) => thing.dispose())
      textures.forEach((texture) => texture.dispose())
      lamp.shadow.dispose()
      bursts.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }

  const lost = (event: Event) => {
    event.preventDefault()
    dead = true
    cancelAnimationFrame(frame)
    options.onLost()
  }
  canvas.addEventListener('webglcontextlost', lost)
  // Card faces need the game font; redraw them once it has loaded.
  void document.fonts?.load('700 100px "Fredoka"').then(() => {
    if (dead) return
    for (const [card, texture] of faces) {
      texture.image = faceTexture(card).image
      texture.needsUpdate = true
    }
    kick()
  }).catch(() => {})

  // Attached last: if anything above throws, no dead canvas stays in the page.
  host.appendChild(canvas)
  return api
}
