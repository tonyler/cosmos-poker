// The cats across the table: how they are built and how they behave.
// Every pose is a handful of numbers that ease towards the current mood.
import * as THREE from 'three'

export type Mood = 'calm' | 'turn' | 'folded' | 'allin' | 'winner'

const FUR = [0x34333d, 0x6a6c7a, 0x4a3a58, 0xbab6b0, 0x7a4a2c, 0x26262e, 0xb87a30, 0x56627c]
const IRIS = [0xffbe1a, 0x1df08c, 0xff8a12, 0x45cfff]
const LOOKS = ['shades', 'tophat', 'bowtie', 'bell', 'visor', 'headphones'] as const
type Look = (typeof LOOKS)[number]

const POSES: Record<Mood, { lean: number; pitch: number; ears: number; eyes: number; puff: number; droop: number }> = {
  calm: { lean: 0, pitch: -0.1, ears: -0.05, eyes: 0.55, puff: 1, droop: 0 },
  turn: { lean: 0.13, pitch: -0.04, ears: -0.16, eyes: 0.7, puff: 1, droop: 0 },
  folded: { lean: -0.04, pitch: 0.2, ears: 0.55, eyes: 0.4, puff: 0.97, droop: 1 },
  allin: { lean: 0.08, pitch: -0.14, ears: -0.22, eyes: 0.95, puff: 1.08, droop: 0 },
  winner: { lean: -0.06, pitch: -0.24, ears: -0.14, eyes: 1, puff: 1.04, droop: 0 },
}

const BONK_MS = 1200
const CHEER_MS = 1700

export function hashOf(id: string) {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0
  return h
}

type Own = <T extends { dispose(): void }>(thing: T) => T
type Triple = [number, number, number]

export function createCatKit(own: Own) {
  const standard = (color: number, roughness = 0.6, metalness = 0) => own(new THREE.MeshStandardMaterial({ color, roughness, metalness }))
  const basic = (color: number) => own(new THREE.MeshBasicMaterial({ color }))

  const ball = own(new THREE.SphereGeometry(1, 24, 18))
  const bead = own(new THREE.SphereGeometry(1, 10, 8))
  const ear = own(new THREE.ConeGeometry(0.14, 0.4, 5))
  const tuft = own(new THREE.ConeGeometry(0.07, 0.17, 4))
  const stripe = own(new THREE.CapsuleGeometry(0.018, 0.085, 3, 8))
  const arm = own(new THREE.CapsuleGeometry(0.085, 0.24, 4, 10))
  const whisker = own(new THREE.CylinderGeometry(0.0055, 0.0035, 0.3, 4).rotateZ(Math.PI / 2))
  const arc = own(new THREE.TorusGeometry(0.058, 0.017, 6, 14, Math.PI))
  const smile = own(new THREE.TorusGeometry(0.03, 0.0075, 5, 10, Math.PI))
  const bar = own(new THREE.BoxGeometry(0.13, 0.026, 0.02))
  const chairBack = own(new THREE.CapsuleGeometry(0.42, 0.34, 4, 16))
  const ringGeometry = own(new THREE.TorusGeometry(0.64, 0.035, 8, 56))

  const dark = standard(0x140b1c, 0.15)
  const pink = standard(0x5c3a42, 0.55)
  const white = basic(0xffffff)
  const ink = basic(0x1a0f24)
  const hair = standard(0x9a948c, 0.5)
  const chair = standard(0x16090d, 0.3, 0.25)
  const gold = standard(0xe9b23f, 0.22, 0.9)
  const coral = standard(0x8c0b24, 0.35)
  const mint = standard(0xb8892e, 0.3, 0.8)
  const felted = standard(0x0b0a0e, 0.55)
  const lens = standard(0x1b1230, 0.08, 0.7)
  const visorGreen = own(new THREE.MeshStandardMaterial({ color: 0x0f8f57, roughness: 0.3, transparent: true, opacity: 0.82, side: THREE.DoubleSide }))
  const water = own(new THREE.MeshStandardMaterial({ color: 0x8fd8ff, emissive: 0x2a86c9, roughness: 0.15 }))
  const sun = basic(0xffd54f)
  const irises = IRIS.map((color) => own(new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.95, roughness: 0.2 })))

  const part = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, p: Triple = [0, 0, 0], s: Triple = [1, 1, 1], cast = true) => {
    const m = new THREE.Mesh(geometry, material)
    m.position.set(...p)
    m.scale.set(...s)
    m.castShadow = cast
    m.receiveShadow = true
    parent.add(m)
    return m
  }
  const node = (parent: THREE.Object3D, p: Triple = [0, 0, 0]) => {
    const g = new THREE.Group()
    g.position.set(...p)
    parent.add(g)
    return g
  }

  /** Each cat wears one thing that no one else at the table has. */
  function dress(look: Look, head: THREE.Group, body: THREE.Group) {
    if (look === 'shades') {
      // Pushed up on the forehead; they come down when the cat is all in.
      const shades = node(head)
      for (const side of [-1, 1]) {
        part(shades, ball, lens, [side * 0.15, 0, 0], [0.12, 0.085, 0.028])
        part(shades, bar, gold, [side * 0.3, 0.02, -0.06], [0.9, 0.6, 0.6], false).rotation.y = side * 0.8
      }
      part(shades, bar, gold, [0, 0.025, 0.01], [0.55, 0.7, 0.7], false)
      return shades
    }
    if (look === 'bowtie') {
      const bow = node(body, [0, 0.6, 0.3])
      for (const side of [-1, 1]) part(bow, tuft, coral, [side * 0.1, 0, 0], [1.3, 1.1, 0.6]).rotation.z = side * Math.PI / 2
      part(bow, bead, gold, [0, 0, 0.02], [0.045, 0.045, 0.045])
    } else if (look === 'bell') {
      const collar = part(body, own(new THREE.TorusGeometry(0.25, 0.032, 8, 32)), coral, [0, 0.65, 0.02])
      collar.rotation.x = Math.PI / 2 + 0.22
      part(body, bead, gold, [0, 0.55, 0.29], [0.075, 0.075, 0.075])
      part(body, bar, ink, [0, 0.525, 0.362], [0.5, 0.45, 0.3], false)
    } else if (look === 'tophat') {
      const hat = node(head, [0.08, 0.34, -0.02])
      hat.rotation.z = -0.22
      part(hat, own(new THREE.CylinderGeometry(0.19, 0.19, 0.025, 24)), felted)
      part(hat, own(new THREE.CylinderGeometry(0.125, 0.115, 0.2, 24)), felted, [0, 0.11, 0])
      part(hat, own(new THREE.CylinderGeometry(0.128, 0.122, 0.05, 24)), coral, [0, 0.045, 0])
    } else if (look === 'headphones') {
      part(head, own(new THREE.TorusGeometry(0.45, 0.032, 8, 36, Math.PI)), mint, [0, 0, -0.04], [1, 0.95, 1])
      const cup = own(new THREE.CylinderGeometry(0.13, 0.13, 0.09, 20).rotateZ(Math.PI / 2))
      for (const side of [-1, 1]) {
        part(head, cup, mint, [side * 0.45, -0.01, -0.02])
        part(head, cup, felted, [side * 0.5, -0.01, -0.02], [0.6, 0.65, 0.65])
      }
    } else if (look === 'visor') {
      const brim = own(new THREE.CylinderGeometry(0.39, 0.39, 0.02, 24, 1, false, -Math.PI / 2, Math.PI))
      part(head, brim, visorGreen, [0, 0.2, 0.1], [1, 1, 0.95]).rotation.x = 0.12
      const band = part(head, own(new THREE.TorusGeometry(0.37, 0.024, 8, 36)), visorGreen, [0, 0.21, 0], [1, 0.82, 1], false)
      band.rotation.x = Math.PI / 2
    }
    return null
  }

  /** `taken` keeps two neighbours from looking the same. */
  function make(id: string, taken: { fur: Set<number>; look: Set<string> }) {
    const hash = hashOf(id)
    const pick = <T>(list: readonly T[], seed: number, used: Set<T>) => {
      for (let i = 0; i < list.length; i++) {
        const item = list[(seed + i) % list.length]!
        if (!used.has(item)) return item
      }
      return list[seed % list.length]!
    }
    const color = pick(FUR, hash % FUR.length, taken.fur)
    const look = pick(LOOKS, (hash >>> 5) % LOOKS.length, taken.look as Set<Look>)
    const pattern = (hash >>> 9) % 3 // tabby, patch, socks
    const side = hash & 1 ? 1 : -1
    const offset = (hash % 5000) / 1000

    // A gold edge of light keeps dark fur readable against a dark room.
    const rim = (material: THREE.MeshStandardMaterial) => {
      material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.52, 0.14) * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.6) * 0.75;')
      }
      return material
    }
    const tone = (hex: THREE.Color) => ({ material: rim(new THREE.MeshStandardMaterial({ color: hex, roughness: 0.55, metalness: 0.08 })), base: hex.clone() })
    const coat = tone(new THREE.Color(color))
    const light = tone(new THREE.Color(color).lerp(new THREE.Color(0xb9aca0), 0.16))
    const mark = tone(color === 0xf1e6d2 ? new THREE.Color(0xdda66a) : new THREE.Color(color).multiplyScalar(0.5))
    const fur = coat.material

    const group = new THREE.Group()
    part(group, chairBack, chair, [0, 0.28, -0.4], [1.08, 1.02, 0.3])
    for (const dx of [-0.26, 0, 0.26]) part(group, bead, gold, [dx, 0.82 - Math.abs(dx) * 0.35, -0.4], [0.035, 0.035, 0.035], false)

    const body = node(group)
    const trunk = node(body)
    part(trunk, ball, fur, [0, 0.24, -0.08], [0.42, 0.52, 0.3])
    part(trunk, ball, light.material, [0, 0.25, 0.11], [0.26, 0.36, 0.13])

    const tail = node(body, [side * 0.24, 0.05, -0.14])
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(side * 0.24, 0.02, 0.1),
      new THREE.Vector3(side * 0.37, 0.27, 0.12), new THREE.Vector3(side * 0.29, 0.62, 0.08),
    ])
    part(tail, own(new THREE.TubeGeometry(curve, 24, 0.072, 10)), fur)
    part(tail, bead, pattern === 1 ? fur : light.material, [side * 0.29, 0.62, 0.08], [0.082, 0.1, 0.082])
    if (pattern === 0) {
      for (const at of [0.45, 0.68]) {
        const p = curve.getPointAt(at)
        const band = part(tail, own(new THREE.TorusGeometry(0.07, 0.018, 6, 16)), mark.material, [p.x, p.y, p.z], [1, 1, 1], false)
        band.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), curve.getTangentAt(at))
      }
    }

    const head = node(body, [0, 0.98, 0])
    part(head, ball, fur, [0, 0, 0], [0.44, 0.38, 0.35])
    const ears = [-1, 1].map((s) => {
      const g = node(head, [s * 0.25, 0.28, -0.01])
      part(g, ear, fur, [0, 0.09, 0], [1, 1, 0.7])
      part(g, ear, pink, [0, 0.07, 0.045], [0.58, 0.68, 0.4], false)
      return g
    })
    for (const s of [-1, 1]) {
      // Cheek fluff, muzzle, mouth and whiskers.
      part(head, tuft, fur, [s * 0.41, -0.09, 0.05]).rotation.z = -s * 1.85
      part(head, tuft, fur, [s * 0.38, -0.18, 0.07], [0.8, 0.8, 0.8]).rotation.z = -s * 2.25
      part(head, ball, light.material, [s * 0.062, -0.135, 0.29], [0.09, 0.07, 0.075], false)
      part(head, smile, ink, [s * 0.031, -0.133, 0.362], [1, 1, 1], false).rotation.z = Math.PI
      for (let k = 0; k < 3; k++) {
        const w = part(head, whisker, hair, [s * 0.27, -0.09 - k * 0.04, 0.32], [1, 1, 1], false)
        w.rotation.set(0, -s * 0.3, s * (0.2 - k * 0.2))
      }
    }
    part(head, bead, pink, [0, -0.082, 0.367], [0.044, 0.03, 0.026], false)
    if (pattern === 0) {
      for (const dx of [-0.085, 0, 0.085]) part(head, stripe, mark.material, [dx, 0.265, 0.232], [1, dx ? 0.8 : 1.15, 0.6], false).rotation.set(-0.72, 0, -dx * 2)
    } else if (pattern === 1) {
      part(head, ball, mark.material, [side * 0.19, 0.13, 0.17], [0.16, 0.15, 0.125], false)
    }

    const iris = irises[(hash >>> 13) % irises.length]!
    const eyes = [-1, 1].map((s) => {
      const g = node(head, [s * 0.152, 0.035, 0.305])
      const open = node(g)
      part(open, ball, dark, [0, 0, -0.006], [0.09, 0.102, 0.042], false)
      part(open, ball, iris, [0, 0, 0.006], [0.076, 0.088, 0.04], false)
      const pupil = part(open, ball, dark, [0, 0, 0.038], [0.017, 0.084, 0.018], false)
      part(open, bead, white, [0.024, 0.03, 0.058], [0.011, 0.011, 0.008], false)
      const shut = part(g, arc, ink, [0, -0.01, 0.05], [1, 1, 1], false)
      const cross = node(g, [0, 0, 0.06])
      for (const turn of [-1, 1]) part(cross, bar, ink, [0, 0, 0], [1, 1, 1], false).rotation.z = turn * 0.75
      shut.visible = cross.visible = false
      return { open, pupil, shut, cross }
    })

    const paws = [-1, 1].map((s) => {
      part(body, arm, fur, [s * 0.3, 0.2, 0.17], [1, 1, 1]).rotation.x = -0.95
      const paw = node(body, [s * 0.3, 0.075, 0.38])
      part(paw, ball, pattern === 2 ? light.material : fur, [0, 0, 0], [0.125, 0.095, 0.145])
      for (const dx of [-0.052, 0, 0.052]) part(paw, bead, pink, [dx, -0.005 + (dx ? 0 : 0.018), 0.138], [0.022, 0.022, 0.014], false)
      return paw
    })

    const shades = dress(look, head, body)

    const sweat = node(head, [side * 0.42, 0.2, 0.2])
    part(sweat, bead, water, [0, 0, 0], [0.055, 0.06, 0.055], false)
    part(sweat, tuft, water, [0, 0.075, 0], [0.75, 0.7, 0.75], false)

    const crown = node(head, [0, 0.42, 0.04])
    part(crown, own(new THREE.CylinderGeometry(0.17, 0.15, 0.09, 20, 1, true)), gold, [0, 0, 0])
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2
      part(crown, tuft, gold, [Math.sin(a) * 0.15, 0.1, Math.cos(a) * 0.15], [0.8, 0.8, 0.8], false)
      part(crown, bead, sun, [Math.sin(a) * 0.15, 0.175, Math.cos(a) * 0.15], [0.027, 0.027, 0.027], false)
    }

    const starShape = own(new THREE.OctahedronGeometry(0.075))
    const stars = node(head, [0, 0.45, 0.05])
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2
      part(stars, starShape, sun, [Math.cos(a) * 0.4, 0, Math.sin(a) * 0.3], [1, 1, 0.45], false)
    }
    sweat.visible = crown.visible = stars.visible = false

    const ring = new THREE.Mesh(ringGeometry, gold)
    ring.receiveShadow = true
    ring.rotation.x = Math.PI / 2
    ring.position.set(0, 0.04, 0.02)
    ring.visible = false
    group.add(ring)

    let mood: Mood = 'calm'
    let yaw = 0
    const pose = { ...POSES.calm, yaw: 0, shades: 0, crown: 0 }
    let bonkAt = -1e9
    let cheerAt = -1e9
    let last = 0

    /** Move to the pose for this moment. True while more frames are needed. */
    function step(time: number, alive: boolean) {
      const dt = Math.min(0.06, Math.max(0, (time - last) / 1000))
      last = time
      const goal = { ...POSES[mood], yaw, shades: mood === 'allin' ? 1 : 0, crown: mood === 'winner' ? 1 : 0 }
      const rate = alive ? 1 - Math.exp(-dt * 11) : 1
      let moving = false
      for (const key of Object.keys(goal) as (keyof typeof goal)[]) {
        pose[key] += (goal[key] - pose[key]) * rate
        if (Math.abs(goal[key] - pose[key]) > 0.008) moving = true
      }

      const t = alive ? time / 1000 + offset : 0
      const bonk = (time - bonkAt) / BONK_MS
      const hit = bonk >= 0 && bonk < 1
      const cheer = (time - cheerAt) / CHEER_MS
      const party = cheer >= 0 && cheer < 1
      const hop = party ? Math.abs(Math.sin(cheer * Math.PI * 4)) * 0.26 * (1 - cheer * 0.6) : 0
      const breath = alive ? Math.sin(t * 2.1) : 0

      body.position.y = hop
      body.rotation.x = pose.lean
      trunk.scale.set(pose.puff + breath * 0.012, 1 + breath * 0.022, pose.puff + breath * 0.02)
      head.position.y = 0.98 + breath * 0.014 - pose.droop * 0.07 - (hit ? Math.sin(Math.min(1, bonk * 4) * Math.PI) * 0.17 : 0)
      head.scale.setScalar(pose.puff)
      head.rotation.set(
        pose.pitch,
        pose.yaw + (alive && mood === 'calm' ? Math.sin(t * 0.53) * 0.08 : 0),
        hit ? Math.sin(bonk * 26) * 0.5 * (1 - bonk) : party ? Math.sin(cheer * 18) * 0.16 * (1 - cheer) : 0,
      )

      // One ear flicks now and then.
      const flick = alive && t % 4.7 < 0.22 ? Math.sin(((t % 4.7) / 0.22) * Math.PI) * 0.35 : 0
      ears.forEach((g, i) => {
        const s = i ? 1 : -1
        g.rotation.set(-pose.ears * 0.6, 0, -s * (0.36 + pose.ears + (s === side ? flick : 0)))
      })

      const blink = alive && (t + 1.3) % 3.9 < 0.13
      const happy = party || mood === 'winner'
      const asleep = mood === 'folded'
      for (const eye of eyes) {
        const closed = !hit && (happy || asleep)
        eye.cross.visible = hit && bonk < 0.75
        eye.open.visible = !closed && !eye.cross.visible
        eye.open.scale.set(pose.eyes, blink ? 0.1 : pose.eyes, 1)
        eye.pupil.scale.x = mood === 'allin' ? 0.055 : 0.034
        eye.shut.visible = closed
        eye.shut.rotation.z = asleep ? Math.PI : 0
      }

      tail.rotation.z = -side * pose.droop * 0.75 + (alive ? Math.sin(t * (mood === 'turn' || mood === 'allin' ? 5 : 1.7)) * (mood === 'folded' ? 0.04 : 0.17) : 0)

      paws.forEach((paw, i) => {
        const tap = alive && mood === 'turn' && i === (side > 0 ? 1 : 0) && t % 2.2 < 0.7 ? Math.abs(Math.sin(t * 13)) * 0.09 : 0
        paw.position.y = 0.075 + tap + (party ? Math.sin(Math.min(1, cheer * 6) * Math.PI / 2) * 0.62 * (1 - Math.max(0, cheer - 0.75) * 4) : 0)
        paw.position.z = 0.38 + (party ? 0.06 : 0)
      })

      if (shades) {
        shades.position.set(0, 0.235 - pose.shades * 0.2, 0.29 + pose.shades * 0.1)
        shades.rotation.x = -0.6 * (1 - pose.shades)
      }
      sweat.visible = mood === 'allin'
      sweat.position.y = 0.2 - (alive ? (t * 0.7) % 1 : 0) * 0.16
      crown.visible = pose.crown > 0.05
      crown.position.y = 0.42 + (1 - pose.crown) * 0.9
      crown.rotation.y = alive ? t * 0.9 : 0
      stars.visible = hit
      stars.rotation.y = bonk * 14
      ring.scale.setScalar(1 + (alive ? Math.sin(t * 5) * 0.045 : 0))

      return moving || hit || party || cheer < 0
    }

    const cards = node(group, [0, 0.27, 0.62])

    return {
      group,
      cards,
      ring,
      color,
      look,
      home: new THREE.Vector3(),
      hadCards: false,
      step,
      mood(next: Mood) {
        mood = next
        const dim = next === 'folded' ? 0.45 : 1
        for (const { material, base } of [coat, light, mark]) material.color.copy(base).multiplyScalar(dim)
      },
      /** Turn the head, in radians, towards whoever matters. */
      turnHead(angle: number) { yaw = angle },
      bonk(time: number) { bonkAt = time },
      cheer(time: number) { cheerAt = time },
    }
  }

  return { make }
}

export type Cat = ReturnType<ReturnType<typeof createCatKit>['make']>
