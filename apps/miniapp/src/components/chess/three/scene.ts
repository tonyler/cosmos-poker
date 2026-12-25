// Chess from your own chair: the same table, lamp and cats as poker, with the
// board between you. The page on top owns every rule and every word; this file
// only shows the position it is given.
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { BRASS, felt, canvasTexture } from '../../../lounge/textures.js'
import { createCatKit, type Cat, type Mood } from '../../table/three/cat.js'
import { createBursts } from '../../table/three/fx.js'
import { createPieceKit } from './pieces.js'
import { planBoard, takenOf } from './plan.js'

export interface ChessModel {
  fen: string
  lastMove: string | null
  myColor: 'white' | 'black'
  turn: 'white' | 'black'
  inCheck: boolean
  result: 'white' | 'black' | 'draw' | null
  selected: string | null
  targets: string[]
  /** The square a keyboard is on. */
  cursor: string | null
  opponentId: string
}

export interface ChessLayout {
  width: number
  height: number
  /** The box the board and the cat are framed in. */
  area: { left: number; top: number; width: number; height: number }
}

export interface Picked { piece: string | null; floor: string | null }

const S = 0.64
/** Half the board, and half of it with its frame. */
const HALF = 4 * S
const EDGE = HALF + 0.3
const TOP = 0.2
const CAT_Z = -4.45
const CAT_SIZE = 2
/** Pieces, against their lathe size. */
const PIECE = 0.92
const FILES = 'abcdefgh'
const HOP_MS = 420

const easeInOut = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2)

interface Tween { start: number; duration: number; step: (k: number) => void; done?: () => void }

export function createChessScene(host: HTMLElement, options: { still: boolean; onLost: () => void }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
  const gl = renderer.getContext()
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER))
  // CPU rasterisers get a lighter picture: no shadows, 1x pixels, no idle fuss.
  const lite = /swiftshader|llvmpipe|software/i.test(name)
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
  renderer.setPixelRatio(lite ? 1 : Math.min(window.devicePixelRatio || 1, coarse ? 1.7 : 2))
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.shadowMap.enabled = !lite
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  const canvas = renderer.domElement
  canvas.setAttribute('aria-hidden', 'true')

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

  let rich = !lite
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(34, 1, 0.5, 120)
  // The same room as the poker table: one warm lamp, soft bounce, a little dusk.
  // Kept even, so no piece burns out at the top or sinks into its square.
  scene.add(new THREE.HemisphereLight(0xb4abc4, 0x1c1612, 0.95))
  const lamp = new THREE.DirectionalLight(0xffe3c2, 1.55)
  lamp.position.set(-4, 8, 2.5)
  lamp.castShadow = !lite
  lamp.shadow.mapSize.set(2048, 2048)
  Object.assign(lamp.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 2, far: 20 })
  lamp.shadow.bias = -0.0004
  lamp.shadow.normalBias = 0.02
  lamp.shadow.radius = 3
  const pool = new THREE.SpotLight(0xffd9a0, 0.9, 0, Math.atan(5.2 / 9), 1, 0)
  pool.position.set(0, 9, 0.8)
  pool.target.position.set(0, 0, -0.4)
  const dusk = new THREE.DirectionalLight(0x8d7ad8, 0.75)
  dusk.position.set(4, 3.5, -6)
  scene.add(lamp, pool, pool.target, dusk)

  // A soft room for the pieces to sit in; they barely reflect it.
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const env = pmrem.fromScene(room, 0.04)
  room.dispose()
  pmrem.dispose()
  own(env)

  // ── Table ────────────────────────────────────────────────────────────────
  const size = { rx: 4.5, rz: 3.95 }
  const table = new THREE.Group()
  scene.add(table)
  const wood = standard({ color: 0x1c1436, roughness: 0.55, metalness: 0.2 })
  const brass = standard({ color: BRASS, roughness: 0.42, metalness: 0.8, emissive: 0x2a1a00 })
  const top = mesh(own(new THREE.CylinderGeometry(1, 0.96, 0.34, 72)), [wood, standard({ map: keep(felt()), roughness: 0.95 }), wood], false)
  top.scale.set(size.rx, 1, size.rz)
  top.position.y = -0.17
  table.add(top)
  const rail = (grow: number, tube: number, y: number, material: THREE.Material) => {
    const points = Array.from({ length: 72 }, (_, i) => {
      const a = (i / 72) * Math.PI * 2
      return new THREE.Vector3(Math.cos(a) * (size.rx + grow), y, Math.sin(a) * (size.rz + grow))
    })
    table.add(mesh(own(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points, true), 144, tube, 10, true)), material))
  }
  rail(0.06, 0.19, -0.02, wood)
  rail(-0.13, 0.03, 0.03, brass)

  // ── Board ────────────────────────────────────────────────────────────────
  // Its lid stops short of the squares: any closer and the far rank flickers
  // through to the wood on a small screen.
  const BASE = TOP - 0.006
  const base = mesh(own(new THREE.BoxGeometry(EDGE * 2, BASE, EDGE * 2)), wood)
  base.position.y = BASE / 2
  table.add(base)
  const trim = own(new THREE.BoxGeometry(1, 0.02, 1))
  for (const side of [-1, 1]) {
    for (const [at, width] of [[EDGE - 0.025, 0.045], [HALF + 0.02, 0.028]] as const) {
      const across = mesh(trim, brass, false)
      across.scale.set(at * 2 + width, 1, width)
      across.position.set(0, TOP + 0.006, side * at)
      const along = mesh(trim, brass, false)
      along.scale.set(width, 1, at * 2 + width)
      along.position.set(side * at, TOP + 0.006, 0)
      table.add(across, along)
    }
  }
  const tile = own(new THREE.PlaneGeometry(S, S).rotateX(-Math.PI / 2))
  const light = standard({ color: 0xa88d6c, roughness: 0.85, metalness: 0 })
  const dark = standard({ color: 0x5d4882, roughness: 0.85, metalness: 0 })
  for (let col = 0; col < 8; col++) {
    for (let row = 0; row < 8; row++) {
      const square = mesh(tile, (col + row) % 2 ? dark : light, false)
      square.position.set((col - 3.5) * S, TOP + 0.001, (row - 3.5) * S)
      table.add(square)
    }
  }
  // File letters on my edge, rank numbers on the right.
  const labels = (mine: 'white' | 'black') => canvasTexture(1024, 1024, (g, w) => {
    g.clearRect(0, 0, w, w)
    g.fillStyle = '#e2b45a'
    g.font = '600 32px "Fredoka", system-ui, sans-serif'
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    const px = w / (EDGE * 2)
    for (let i = 0; i < 8; i++) {
      const along = (EDGE + (i - 3.5) * S) * px
      const rim = (EDGE + HALF + 0.14) * px
      g.fillText((mine === 'white' ? FILES : 'hgfedcba')[i]!, along, rim)
      g.fillText((mine === 'white' ? '87654321' : '12345678')[i]!, rim, along)
    }
  })
  const labelMaterial = own(new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }))
  const labelPlane = new THREE.Mesh(own(new THREE.PlaneGeometry(EDGE * 2, EDGE * 2).rotateX(-Math.PI / 2)), labelMaterial)
  labelPlane.position.y = TOP + 0.02
  table.add(labelPlane)

  // ── Marks on the squares ─────────────────────────────────────────────────
  const glow = (paint: (g: CanvasRenderingContext2D, w: number) => void) =>
    own(new THREE.MeshBasicMaterial({ map: keep(canvasTexture(128, 128, paint)), transparent: true, depthWrite: false, toneMapped: false }))
  const radial = (stops: [number, string][]) => (g: CanvasRenderingContext2D, w: number) => {
    const gradient = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2)
    for (const [at, color] of stops) gradient.addColorStop(at, color)
    g.fillStyle = gradient
    g.fillRect(0, 0, w, w)
  }
  const dotPaint = glow(radial([[0, 'rgba(190,255,224,1)'], [0.24, 'rgba(25,230,140,1)'], [0.3, 'rgba(25,230,140,0.55)'], [0.62, 'rgba(25,230,140,0)']]))
  const hitPaint = glow(radial([[0.5, 'rgba(25,230,140,0)'], [0.72, 'rgba(25,230,140,0.95)'], [0.82, 'rgba(180,255,220,1)'], [1, 'rgba(25,230,140,0)']]))
  const checkPaint = glow(radial([[0, 'rgba(255,42,79,1)'], [0.55, 'rgba(229,23,63,0.85)'], [1, 'rgba(229,23,63,0)']]))
  const selPaint = glow(radial([[0, 'rgba(255,238,170,1)'], [0.55, 'rgba(244,185,52,0.8)'], [1, 'rgba(244,185,52,0.15)']]))
  const lastPaint = own(new THREE.MeshBasicMaterial({ color: 0xf4b934, transparent: true, opacity: 0.38, depthWrite: false }))
  const cursorPaint = own(new THREE.MeshBasicMaterial({ color: 0xfff4d0, transparent: true, opacity: 0.45, depthWrite: false }))
  const marks = new THREE.Group()
  table.add(marks)
  let pulses: { mesh: THREE.Mesh; size: number }[] = []

  // ── Pieces ───────────────────────────────────────────────────────────────
  const makePiece = createPieceKit(own, env.texture, lite)
  const pieces = new Map<string, THREE.Group>()
  const graves = new THREE.Group()
  table.add(graves)
  let mySide: 'white' | 'black' = 'white'
  const spot = (square: string) => {
    const file = FILES.indexOf(square[0]!)
    const rank = Number(square[1]) - 1
    const flip = mySide === 'black' ? -1 : 1
    return new THREE.Vector3((file - 3.5) * S * flip, TOP, (3.5 - rank) * S * flip)
  }
  const spawn = (square: string, code: string) => {
    const piece = makePiece(code)
    piece.position.copy(spot(square))
    piece.scale.setScalar(PIECE)
    piece.userData.square = square
    piece.userData.code = code
    pieces.set(square, piece)
    table.add(piece)
    return piece
  }
  /** Captured pieces stand either side of the cat: what I took on the left, what it took on the right. */
  const graveSpot = (color: string, n: number) => {
    const side = color === mySide[0] ? 1 : -1
    return new THREE.Vector3(side * (1.12 + (n % 8) * 0.17), 0, -EDGE - 0.3 - Math.floor(n / 8) * 0.26)
  }
  const bury = (fen: string) => {
    graves.clear()
    for (const color of ['w', 'b'] as const) {
      takenOf(fen, color).forEach((type, n) => {
        const piece = makePiece(`${color}:${type}`)
        piece.position.copy(graveSpot(color, n))
        piece.scale.setScalar(0.58)
        graves.add(piece)
      })
    }
  }

  // ── The cat across ───────────────────────────────────────────────────────
  const kit = createCatKit(own)
  let cat: Cat | null = null
  let catId = ''
  const seatCat = (id: string) => {
    if (catId === id) return
    if (cat) scene.remove(cat.group)
    catId = id
    cat = kit.make(id, { fur: new Set(), look: new Set() })
    cat.home.set(0, 0, CAT_Z)
    cat.group.position.copy(cat.home)
    cat.group.scale.setScalar(CAT_SIZE)
    scene.add(cat.group)
  }

  // ── Animation ────────────────────────────────────────────────────────────
  let tweens: Tween[] = []
  let frame = 0
  let dead = false
  let ready = false
  let dirty = true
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
    const moving = cat?.step(now, alive) ?? false
    const beat = alive ? 1 + Math.sin(now / 190) * 0.09 : 1
    for (const { mesh: mark, size } of pulses) mark.scale.setScalar(size * beat)
    if (dirty || moving || current.length) renderer.shadowMap.needsUpdate = true
    dirty = false
    if (ready && !dead) renderer.render(scene, camera)
    drew = true
    drawn = now
    busy = tweens.length > 0 || moving
    if ((busy || alive) && !frame && !dead) frame = requestAnimationFrame(tick)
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
  const after = (delay: number, run: () => void) => (delay > 0 && !options.still ? tween(0, () => {}, delay, run) : run())
  const bursts = createBursts(scene, tween, options.still)

  const hop = (object: THREE.Object3D, to: THREE.Vector3, height: number, duration: number, done?: () => void) => {
    let from: THREE.Vector3 | null = null
    tween(duration, (k) => {
      from ??= object.position.clone()
      object.position.lerpVectors(from, to, easeInOut(k))
      object.position.y += Math.sin(Math.PI * k) * height
    }, 0, done)
  }
  const shake = () => tween(380, (k) => { table.position.y = Math.sin(k * 40) * 0.05 * (1 - k) })

  // ── State ────────────────────────────────────────────────────────────────
  let model: ChessModel | null = null
  let layout: ChessLayout | null = null

  const lay = (square: string, material: THREE.Material, size = 1, lift = 0.008) => {
    const m = new THREE.Mesh(tile, material)
    m.position.copy(spot(square)).y = TOP + lift
    m.scale.setScalar(size)
    marks.add(m)
    return { mesh: m, size }
  }

  const drawMarks = (next: ChessModel) => {
    marks.clear()
    pulses = []
    if (next.lastMove) for (const square of [next.lastMove.slice(0, 2), next.lastMove.slice(2, 4)]) lay(square, lastPaint)
    if (next.inCheck) {
      const king = [...pieces].find(([, p]) => p.userData.code === `${next.turn[0]}:king`)?.[0]
      if (king) pulses.push(lay(king, checkPaint, 1.45, 0.012))
    }
    if (next.selected) lay(next.selected, selPaint, 1.15, 0.01)
    if (next.cursor) lay(next.cursor, cursorPaint, 0.92, 0.014)
    for (const target of next.targets) pulses.push(lay(target, pieces.has(target) ? hitPaint : dotPaint, pieces.has(target) ? 1.3 : 1, 0.016))
  }

  const update = (next: ChessModel) => {
    if (dead) return
    const prev = model
    model = next
    seatCat(next.opponentId)

    const turned = !prev || prev.myColor !== next.myColor
    if (turned) {
      mySide = next.myColor
      for (const piece of pieces.values()) table.remove(piece)
      pieces.clear()
      const texture = keep(labels(mySide))
      labelMaterial.map = texture
      labelMaterial.needsUpdate = true
    }

    const moved = turned || !prev || prev.fen !== next.fen
    if (moved) {
      const had = new Map([...pieces].map(([square, p]) => [square, p.userData.code as string]))
      const plan = planBoard(had, next.fen, next.lastMove)
      const animate = !turned && plan.moves.length > 0
      const lands = animate && !options.still ? HOP_MS : 0

      const victim = plan.captured ? pieces.get(plan.captured) : undefined
      if (plan.captured) pieces.delete(plan.captured)
      for (const { from, to } of plan.moves) {
        const piece = pieces.get(from)
        if (!piece) continue
        pieces.delete(from)
        pieces.set(to, piece)
        piece.userData.square = to
        const knight = (piece.userData.code as string).endsWith('knight')
        const landing = spot(to)
        hop(piece, landing, knight ? 1.25 : 0.34, HOP_MS, () => bursts.shockwave(landing, piece.userData.code[0] === 'w' ? 0xf4b934 : 0xe5173f, 0, 0.55))
      }
      if (victim) {
        const color = (victim.userData.code as string)[0]!
        const theirs = color !== mySide[0]
        const at = victim.position.clone()
        after(lands * 0.75, () => {
          bursts.sparks(at.clone().setY(TOP + 0.3), 0, 20, 1.3)
          bursts.shockwave(at, 0xfff0bd, 0, 1.5)
          shake()
          // Knocked off the board, spinning, to where the taken ones stand.
          const slot = graveSpot(color, Math.max(0, takenOf(next.fen, color as 'w' | 'b').length - 1))
          hop(victim, slot, 2.1, 640, () => { table.remove(victim); bury(model!.fen) })
          tween(640, (k) => { victim.rotation.x = k * Math.PI * 4; victim.scale.setScalar(PIECE - (PIECE - 0.58) * k) })
          if (theirs) cat?.bonk(performance.now())
          else cat?.cheer(performance.now())
        })
      }
      // Promotion, or a position that arrived without a move we can follow.
      after(lands, () => {
        if (model?.fen !== next.fen) return
        for (const square of plan.remove) {
          const piece = pieces.get(square)
          if (piece) table.remove(piece)
          pieces.delete(square)
        }
        for (const { square, piece } of plan.add) spawn(square, piece)
        if (plan.moves.length && plan.add.length) bursts.confetti(spot(plan.add[0]!.square).setY(0.9))
        drawMarks(model)
        kick()
      })
      if (!victim) bury(next.fen)
    }

    // The one you hold floats above its square.
    for (const [square, piece] of pieces) {
      const lifted = square === next.selected
      if (lifted === Boolean(piece.userData.lifted)) continue
      piece.userData.lifted = lifted
      const from = piece.position.y
      const to = TOP + (lifted ? 0.24 : 0)
      tween(160, (k) => { piece.position.y = from + (to - from) * k })
    }
    drawMarks(next)

    if (cat) {
      const over = next.result !== null
      const theirTurn = next.turn !== next.myColor
      const mood: Mood = over
        ? next.result === 'draw' ? 'calm' : next.result === next.myColor ? 'folded' : 'winner'
        : theirTurn ? (next.inCheck ? 'allin' : 'turn') : 'calm'
      cat.mood(mood)
      cat.ring.visible = theirTurn && !over
      // It watches the square that just changed while it thinks, and you otherwise.
      const watch = theirTurn && next.lastMove ? spot(next.lastMove.slice(2, 4)) : camera.position
      cat.turnHead(THREE.MathUtils.clamp(Math.atan2(watch.x, watch.z - CAT_Z), -0.55, 0.55))
    }

    if (next.result && !prev?.result && next.result !== 'draw') {
      const loser = next.result === 'white' ? 'b' : 'w'
      const king = [...pieces.values()].find((p) => p.userData.code === `${loser}:king`)
      const lands = options.still ? 0 : HOP_MS + 150
      if (king) {
        const x = king.position.x
        // The beaten king goes over.
        tween(700, (k) => {
          king.rotation.z = -easeInOut(k) * 1.45
          king.position.x = x + easeInOut(k) * 0.3
          king.position.y = TOP + Math.sin(Math.PI * k) * 0.12 + 0.2 * k
        }, lands)
      }
      if (next.result === next.myColor) {
        bursts.confetti(new THREE.Vector3(-1.6, 1.2, 1), lands)
        bursts.confetti(new THREE.Vector3(1.6, 1.2, 1), lands + 180)
      } else {
        after(lands, () => cat?.cheer(performance.now()))
      }
    }
    kick()
  }

  /** Aim from the chair, then scale and slide the picture into its box. */
  const frameTable = () => {
    if (!layout) return
    const { width, height, area } = layout
    const portrait = area.width / area.height < 1.05
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    // Higher on a phone, so the far squares stay big enough for a thumb.
    const elevation = THREE.MathUtils.degToRad(portrait ? 57 : 42)
    // Further back on a phone flattens the view, so the far squares grow.
    const distance = portrait ? 24 : 15
    camera.position.set(0, Math.sin(elevation) * distance, Math.cos(elevation) * distance)
    camera.lookAt(0, 0, -0.6)
    camera.updateMatrixWorld()
    const points: THREE.Vector3[] = []
    for (const x of [-EDGE, EDGE]) for (const z of [-EDGE, EDGE + 0.55]) points.push(new THREE.Vector3(x, TOP, z))
    // The cat's ears and shoulders.
    for (const x of [-0.6, 0.6]) points.push(new THREE.Vector3(x * CAT_SIZE, 1.68 * CAT_SIZE, CAT_Z))
    const flat = points.map((p) => p.project(camera))
    const xs = flat.map((p) => ((p.x + 1) / 2) * width)
    const ys = flat.map((p) => ((1 - p.y) / 2) * height)
    const box = { l: Math.min(...xs), r: Math.max(...xs), t: Math.min(...ys), b: Math.max(...ys) }
    const scale = Math.min((area.width - 6) / (box.r - box.l), area.height / (box.b - box.t))
    const centre = { x: ((box.l + box.r) / 2 / width) * 2 - 1, y: 1 - ((box.t + box.b) / 2 / height) * 2 }
    const goal = { x: ((area.left + area.width / 2) / width) * 2 - 1, y: 1 - ((area.top + area.height / 2) / height) * 2 }
    camera.projectionMatrix.premultiply(new THREE.Matrix4().set(scale, 0, 0, goal.x - centre.x * scale, 0, scale, 0, goal.y - centre.y * scale, 0, 0, 1, 0, 0, 0, 0, 1))
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
  }

  const ray = new THREE.Raycaster()
  const squareAt = (point: THREE.Vector3) => {
    const flip = mySide === 'black' ? -1 : 1
    const file = Math.floor((point.x * flip) / S + 4)
    const rank = Math.floor((-point.z * flip) / S + 4)
    return file >= 0 && file < 8 && rank >= 0 && rank < 8 ? FILES[file]! + (rank + 1) : null
  }

  const api = {
    update,
    resize(next: ChessLayout) {
      if (dead || !next.width || !next.height || next.area.height <= 0) return
      layout = next
      renderer.setSize(next.width, next.height, false)
      frameTable()
      ready = true
      kick()
    },
    /** What is under a point of the screen: a piece, and the square behind it. */
    pick(x: number, y: number): Picked {
      if (dead || !layout) return { piece: null, floor: null }
      ray.setFromCamera(new THREE.Vector2((x / layout.width) * 2 - 1, 1 - (y / layout.height) * 2), camera)
      const hit = ray.intersectObjects([...pieces.values()], true)[0]?.object
      let owner: THREE.Object3D | null = hit ?? null
      while (owner && !owner.userData.square) owner = owner.parent
      const floor = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -TOP), new THREE.Vector3())
      return { piece: (owner?.userData.square as string | undefined) ?? null, floor: floor ? squareAt(floor) : null }
    },
    /** The middle of a square on screen. */
    where(square: string) {
      const p = spot(square).project(camera)
      return { x: ((p.x + 1) / 2) * (layout?.width ?? 0), y: ((1 - p.y) / 2) * (layout?.height ?? 0) }
    },
    dispose() {
      dead = true
      cancelAnimationFrame(frame)
      tweens = []
      canvas.removeEventListener('webglcontextlost', lost)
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
  // The edge letters want the game font; redraw them once it has loaded.
  void document.fonts?.load('600 32px "Fredoka"').then(() => {
    if (dead || !model) return
    labelMaterial.map = keep(labels(mySide))
    labelMaterial.needsUpdate = true
    kick()
  }).catch(() => {})

  // Attached last: if anything above throws, no dead canvas stays in the page.
  host.appendChild(canvas)
  return api
}
