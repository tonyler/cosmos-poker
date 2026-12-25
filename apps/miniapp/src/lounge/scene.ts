// The MEOW parlour table: cards, chips, a chess board and a ball of yarn on one
// round felt. Switching game turns the table. Plain three.js, loaded on demand.
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import {
  BRASS, CORAL, INK, IVORY, TEAL,
  cardBack, cardFace, checkerboard, chipEdge, chipTop, felt, softShadow, type Suit,
} from './textures.js'

export type LoungeView = 'home' | 'poker' | 'chess' | 'poker-wait' | 'chess-wait'

const VIEWS: Record<LoungeView, { turn: number; height: number; zoom: number; sway: number }> = {
  home: { turn: -0.32, height: 0.74, zoom: 1, sway: 0 },
  poker: { turn: 0, height: 0.72, zoom: 0.95, sway: 0 },
  chess: { turn: Math.PI, height: 0.68, zoom: 0.92, sway: 0 },
  'poker-wait': { turn: 0, height: 0.95, zoom: 0.98, sway: 0.3 },
  'chess-wait': { turn: Math.PI, height: 0.9, zoom: 0.92, sway: 0.3 },
}

const CARD_W = 0.92
const CARD_H = 1.29

function cardShape() {
  const w = CARD_W / 2
  const h = CARD_H / 2
  const r = 0.08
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
  return s
}

function build(table: THREE.Group, textures: THREE.Texture[], software: boolean) {
  const keep = <T extends THREE.Texture>(t: T) => { textures.push(t); return t }
  const standard = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p)
  const lacquer = (color: THREE.ColorRepresentation, roughness = 0.35) =>
    software
      ? standard({ color, roughness, metalness: 0.12 })
      : new THREE.MeshPhysicalMaterial({ color, roughness, clearcoat: 0.8, clearcoatRoughness: 0.25 })
  const brass = standard({ color: BRASS, metalness: software ? 0.55 : 1, roughness: software ? 0.38 : 0.28 })

  const add = <T extends THREE.Object3D>(object: T, x = 0, y = 0, z = 0, parent: THREE.Object3D = table) => {
    object.position.set(x, y, z)
    parent.add(object)
    return object
  }
  const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[]) => {
    const m = new THREE.Mesh(geometry, material)
    m.castShadow = true
    m.receiveShadow = true
    return m
  }

  // ── Table ────────────────────────────────────────────────────────────────
  const wood = lacquer(0x0c090b, 0.25)
  const top = standard({ map: keep(felt()), roughness: 0.95, envMapIntensity: 0.3 })
  add(mesh(new THREE.CylinderGeometry(3.45, 3.3, 0.34, 96), [wood, top, wood]), 0, -0.17, 0).castShadow = false
  const rim = add(mesh(new THREE.TorusGeometry(3.5, 0.2, 24, 128), lacquer(0x120b0d, 0.2)), 0, -0.02, 0)
  rim.rotation.x = Math.PI / 2
  for (const [radius, tube, y] of [[3.29, 0.035, 0.015], [3.71, 0.022, -0.05]]) {
    add(mesh(new THREE.TorusGeometry(radius, tube, 12, 128), brass), 0, y, 0).rotation.x = Math.PI / 2
  }

  // ── Cards ────────────────────────────────────────────────────────────────
  const shape = cardShape()
  const body = new THREE.ExtrudeGeometry(shape, { depth: 0.016, bevelEnabled: false })
  body.rotateX(-Math.PI / 2)
  const sheet = new THREE.ShapeGeometry(shape)
  const uv = sheet.attributes.uv
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / CARD_W + 0.5, uv.getY(i) / CARD_H + 0.5)
  sheet.rotateX(-Math.PI / 2)
  const edge = standard({ color: IVORY, roughness: 0.6 })
  const back = standard({ map: keep(cardBack()), roughness: 0.5, envMapIntensity: 0.4 })
  const card = (face: THREE.Material) => {
    const group = new THREE.Group()
    group.add(mesh(body, edge))
    const front = mesh(sheet, face)
    front.position.y = 0.018
    front.castShadow = false
    group.add(front)
    return group
  }

  const deals: { object: THREE.Object3D; to: THREE.Vector3; delay: number }[] = []
  const deal = (object: THREE.Object3D, delay: number) => deals.push({ object, to: object.position.clone(), delay })

  const hand: [string, Suit][] = [['A', 'spade'], ['K', 'heart'], ['Q', 'club'], ['J', 'diamond']]
  hand.forEach(([rank, suit], i) => {
    const angle = 0.51 - i * 0.34
    const face = standard({ map: keep(cardFace(rank, suit)), roughness: 0.5, envMapIntensity: 0.35 })
    const c = add(card(face), -Math.sin(angle) * 2.1 + 0.05, 0.03 + i * 0.022, 3.75 - Math.cos(angle) * 2.1)
    c.rotation.y = angle
    deal(c, 0.15 + i * 0.09)
  })

  for (let i = 0; i < 12; i++) {
    const c = add(card(back), -2.05, 0.004 + i * 0.019, 0.45)
    c.rotation.y = 0.35 + (i % 3) * 0.012
  }

  const floating = add(card(back), -2.3, 1.15, 0.9)
  floating.rotation.set(0.95, 0.5, -0.3)
  // Seen from below once the table turns, so it needs a back there too.
  const under = add(mesh(sheet, back), 0, -0.002, 0, floating)
  under.rotation.z = Math.PI

  // ── Chips ────────────────────────────────────────────────────────────────
  const chipGeometry = new THREE.CylinderGeometry(0.3, 0.3, 0.075, 40)
  const chipSet = (base: string, accent: string) => {
    const face = standard({ map: keep(chipTop(base, accent)), roughness: 0.4 })
    return [standard({ map: keep(chipEdge(base, accent)), roughness: 0.4 }), face, face]
  }
  const coral = chipSet(CORAL, IVORY)
  const teal = chipSet(TEAL, IVORY)
  const ink = chipSet(INK, BRASS)
  const ivory = chipSet(IVORY, '#4a1f45')
  const stacks: [THREE.Material[], number, number, number][] = [
    [coral, 7, 1.72, 1.3], [ink, 11, 2.33, 0.86], [ivory, 4, 2.3, 1.68],
    [teal, 6, -1.95, 1.62], [coral, 2, -1.35, 2.2],
  ]
  stacks.forEach(([materials, count, x, z], s) => {
    const stack = add(new THREE.Group(), x, 0, z)
    for (let i = 0; i < count; i++) {
      const chip = add(mesh(chipGeometry, materials), Math.sin(i * 7 + s) * 0.018, 0.04 + i * 0.077, Math.cos(i * 5 + s) * 0.018, stack)
      chip.rotation.y = i * 0.9 + s
    }
    deal(stack, 0.35 + s * 0.07)
  })
  const loose = add(mesh(chipGeometry, teal), 1.05, 0.29, 2.35)
  loose.rotation.set(Math.PI / 2 - 0.12, 0, 0.5)

  // ── Chess ────────────────────────────────────────────────────────────────
  const board = add(new THREE.Group(), 0, 0, -1.45)
  add(mesh(new THREE.BoxGeometry(2.86, 0.13, 2.86), wood), 0, 0.065, 0, board)
  for (const side of [-1, 1]) {
    add(mesh(new THREE.BoxGeometry(2.72, 0.022, 0.028), brass), 0, 0.14, side * 1.33, board)
    add(mesh(new THREE.BoxGeometry(0.028, 0.022, 2.72), brass), side * 1.33, 0.14, 0, board)
  }
  const squares = mesh(new THREE.PlaneGeometry(2.56, 2.56), standard({ map: keep(checkerboard()), roughness: 0.38 }))
  squares.rotation.x = -Math.PI / 2
  squares.castShadow = false
  add(squares, 0, 0.132, 0, board)

  const lathe = (points: [number, number][]) => new THREE.LatheGeometry(points.map(([x, y]) => new THREE.Vector2(x, y)), 28)
  const pawnBody = lathe([[0, 0], [0.13, 0], [0.135, 0.04], [0.085, 0.075], [0.05, 0.19], [0.085, 0.215], [0, 0.22]])
  const tallBody = lathe([[0, 0], [0.155, 0], [0.16, 0.05], [0.1, 0.09], [0.065, 0.34], [0.12, 0.38], [0.06, 0.41], [0, 0.42]])
  const rookBody = lathe([[0, 0], [0.15, 0], [0.155, 0.05], [0.095, 0.09], [0.085, 0.25], [0.13, 0.28], [0.13, 0.38], [0, 0.38]])
  const skull = new THREE.SphereGeometry(0.09, 24, 18)
  const ear = new THREE.ConeGeometry(0.038, 0.085, 4)
  const collar = new THREE.TorusGeometry(0.075, 0.018, 8, 28)
  const light = lacquer(0xf1e4c8, 0.3)
  const dark = lacquer(0x1a0c20, 0.25)

  const catHeadPiece = (piece: THREE.Group, material: THREE.Material, y: number, scale: number) => {
    const head = add(mesh(skull, material), 0, y, 0, piece)
    head.scale.setScalar(scale)
    for (const side of [-1, 1]) {
      const e = add(mesh(ear, material), side * 0.052 * scale, y + 0.085 * scale, 0, piece)
      e.scale.setScalar(scale)
      e.rotation.z = -side * 0.34
    }
    return head
  }
  type Kind = 'pawn' | 'king' | 'queen' | 'rook' | 'knight'
  const piece = (kind: Kind, material: THREE.Material, file: number, rank: number) => {
    const group = add(new THREE.Group(), (file - 3.5) * 0.32, 0.135, (rank - 3.5) * 0.32, board)
    if (kind === 'pawn') {
      add(mesh(pawnBody, material), 0, 0, 0, group)
      catHeadPiece(group, material, 0.29, 0.92)
    } else if (kind === 'rook') {
      add(mesh(rookBody, material), 0, 0, 0, group)
      for (const side of [-1, 1]) add(mesh(ear, material), side * 0.075, 0.42, 0, group).rotation.z = -side * 0.2
    } else if (kind === 'knight') {
      add(mesh(pawnBody, material), 0, 0, 0, group).scale.set(1.2, 1, 1.2)
      const head = catHeadPiece(group, material, 0.36, 1.35)
      const muzzle = add(mesh(skull, material), 0, head.position.y - 0.035, 0.11, group)
      muzzle.scale.set(0.7, 0.55, 0.75)
      group.rotation.y = rank > 3 ? Math.PI - 0.5 : 0.5
    } else {
      add(mesh(tallBody, material), 0, 0, 0, group)
      catHeadPiece(group, material, 0.5, 1.12)
      const ring = add(mesh(collar, brass), 0, 0.41, 0, group)
      ring.rotation.x = Math.PI / 2
      if (kind === 'king') add(mesh(new THREE.OctahedronGeometry(0.05), brass), 0, 0.68, 0, group)
    }
    group.scale.setScalar(1.12)
  }
  piece('king', light, 4, 7); piece('queen', light, 2, 6); piece('knight', light, 5, 5)
  piece('rook', light, 0, 7); piece('pawn', light, 1, 5); piece('pawn', light, 4, 4); piece('pawn', light, 6, 6)
  piece('king', dark, 3, 0); piece('knight', dark, 2, 2); piece('rook', dark, 7, 0)
  piece('pawn', dark, 1, 1); piece('pawn', dark, 4, 3); piece('pawn', dark, 6, 1); piece('queen', dark, 6, 2)

  return { deals, floating }
}

export function createLoungeScene(host: HTMLElement, options: {
  view: LoungeView
  still: boolean
  onLost: () => void
}) {
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
  // Reduced motion, or a software WebGL driver (SwiftShader/llvmpipe): single
  // frames at 1x resolution so CPU rasterization never stalls button clicks.
  const gl = renderer.getContext()
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const rendererName = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER))
  const software = /swiftshader|llvmpipe|software/i.test(rendererName)
  let frozen = options.still || software

  renderer.setPixelRatio(software ? 1 : Math.min(window.devicePixelRatio || 1, coarse ? 1.6 : 1.8))
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.shadowMap.enabled = !software
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.shadowMap.autoUpdate = !frozen
  const canvas = renderer.domElement
  canvas.setAttribute('aria-hidden', 'true')

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 80)
  const textures: THREE.Texture[] = []

  let environment: THREE.WebGLRenderTarget | null = null
  if (!software) {
    const pmrem = new THREE.PMREMGenerator(renderer)
    const room = new RoomEnvironment()
    environment = pmrem.fromScene(room, 0.04)
    room.dispose()
    pmrem.dispose()
    scene.environment = environment.texture
    scene.environmentIntensity = 0.32
  }

  scene.add(new THREE.HemisphereLight(0xffedd2, 0x1c1032, software ? 1.05 : 0.65))
  const lamp = new THREE.SpotLight(0xffdcab, 2.7, 0, Math.PI / 6, 0.75, 0)
  lamp.position.set(2.6, 9, 3.4)
  lamp.castShadow = !software
  lamp.shadow.mapSize.set(1024, 1024)
  lamp.shadow.bias = -0.0005
  lamp.shadow.radius = 4
  lamp.shadow.camera.near = 4
  lamp.shadow.camera.far = 18
  scene.add(lamp)
  const moon = new THREE.DirectionalLight(0xff2a55, 1.4)
  moon.position.set(-6, 3, -4)
  scene.add(moon)
  const ember = new THREE.PointLight(0xff6a45, 9, 12, 2)
  ember.position.set(4.6, 1.6, -1.5)
  scene.add(ember)

  const table = new THREE.Group()
  scene.add(table)
  const { deals, floating } = build(table, textures, software)

  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(11, 11),
    new THREE.MeshBasicMaterial({ map: softShadow(), transparent: true, depthWrite: false }),
  )
  textures.push(shadow.material.map!)
  shadow.rotation.x = -Math.PI / 2
  shadow.position.y = -1.15
  scene.add(shadow)

  const motes = new THREE.BufferGeometry()
  const points = new Float32Array(70 * 3)
  for (let i = 0; i < 70; i++) {
    points.set([Math.sin(i * 12.9) * 4.2, 0.4 + ((i * 0.618) % 1) * 2.8, Math.cos(i * 7.3) * 3.4], i * 3)
  }
  motes.setAttribute('position', new THREE.BufferAttribute(points, 3))
  const dust = new THREE.Points(motes, new THREE.PointsMaterial({
    color: 0xffd9a0, size: 0.028, transparent: true, opacity: 0.55,
    depthWrite: false, blending: THREE.AdditiveBlending,
  }))
  scene.add(dust)

  let view = options.view
  const now = { ...VIEWS[view] }
  const pointer = { x: 0, y: 0 }
  const eased = { x: 0, y: 0 }
  let width = 0
  let height = 0
  let age = 0
  let clock = 0
  let frame = 0
  let last = 0
  let slow = 0

  const draw = () => {
    if (!width || !height) return
    for (const { object, to, delay } of deals) {
      const k = Math.min(1, Math.max(0, (age - delay) / 0.55))
      const left = (1 - k) ** 3
      object.position.set(to.x * (1 - left * 0.25), to.y + left * 1.6, to.z * (1 - left * 0.25))
      object.visible = age >= delay
    }
    floating.position.y = 1.15 + Math.sin(clock * 0.9) * 0.09
    floating.rotation.y = 0.5 + Math.sin(clock * 0.45) * 0.28

    table.rotation.y = now.turn + Math.sin(clock * 0.22) * now.sway
    // The floating card keeps leaning towards the viewer as the table turns.
    floating.rotation.x = 0.95 * Math.cos(table.rotation.y)
    // Frame the whole table: wide canvases are bound by height, narrow ones by width.
    const aspect = width / height
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
    const distance = Math.max(2.55 / tan, (aspect < 1.2 ? 3.45 : 3.95) / (tan * aspect)) * now.zoom
    const lift = now.height + eased.y * 0.05
    const yaw = eased.x * 0.09
    camera.position.set(
      Math.sin(yaw) * Math.cos(lift) * distance,
      Math.sin(lift) * distance,
      Math.cos(yaw) * Math.cos(lift) * distance,
    )
    camera.lookAt(0, 0.05, 0.3)
    renderer.render(scene, camera)
  }

  const settle = () => {
    age = 10
    Object.assign(now, VIEWS[view], { sway: 0 })
    renderer.shadowMap.needsUpdate = true
    draw()
  }
  const freeze = () => {
    frozen = true
    renderer.shadowMap.autoUpdate = false
    cancelAnimationFrame(frame)
    settle()
  }

  const tick = (time: number) => {
    frame = requestAnimationFrame(tick)
    // Phones draw at 30 fps to stay cool.
    if (coarse && time - last < 30) return
    const elapsed = last ? (time - last) / 1000 : 0.016
    const dt = Math.min(0.05, elapsed)
    last = time
    // The deal-in follows the wall clock, so cards never lag on slow devices.
    age += Math.min(0.25, elapsed)
    // Under about 15 fps for a while: stop animating.
    slow = elapsed > 0.065 ? slow + 1 : Math.max(0, slow - 1)
    if (slow >= 8) return freeze()
    clock += dt
    const k = 1 - Math.exp(-dt * 5)
    const goal = VIEWS[view]
    now.turn += (goal.turn - now.turn) * k
    now.height += (goal.height - now.height) * k
    now.zoom += (goal.zoom - now.zoom) * k
    now.sway += (goal.sway - now.sway) * k
    eased.x += (pointer.x - eased.x) * k * 0.6
    eased.y += (pointer.y - eased.y) * k * 0.6
    dust.rotation.y = clock * 0.025
    draw()
  }

  const resize = () => {
    const nextWidth = host.clientWidth
    const nextHeight = host.clientHeight
    if (!nextWidth || !nextHeight || (nextWidth === width && nextHeight === height)) return
    width = nextWidth
    height = nextHeight
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    if (frozen) renderer.shadowMap.needsUpdate = true
    draw()
  }
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
  observer?.observe(host)

  const move = (event: PointerEvent) => {
    pointer.x = (event.clientX / window.innerWidth) * 2 - 1
    pointer.y = (event.clientY / window.innerHeight) * 2 - 1
  }
  if (!coarse && !options.still) window.addEventListener('pointermove', move, { passive: true })
  const lost = (event: Event) => {
    event.preventDefault()
    frozen = true
    cancelAnimationFrame(frame)
    options.onLost()
  }
  canvas.addEventListener('webglcontextlost', lost)

  // Attached last: if anything above throws, no dead canvas stays in the page.
  host.appendChild(canvas)
  if (frozen) {
    age = 10
    Object.assign(now, VIEWS[view], { sway: 0 })
  }
  resize()
  if (!frozen) frame = requestAnimationFrame(tick)

  return {
    setView(next: LoungeView) {
      view = next
      if (frozen) settle()
    },
    dispose() {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('pointermove', move)
      canvas.removeEventListener('webglcontextlost', lost)
      scene.traverse((object) => {
        if (!(object instanceof THREE.Mesh || object instanceof THREE.Points)) return
        object.geometry.dispose()
        for (const material of [object.material].flat()) material.dispose()
      })
      textures.forEach((texture) => texture.dispose())
      environment?.dispose()
      lamp.shadow.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}
