// Chess pieces turned on a lathe: matte ivory against charcoal slate, each with its own outline.
import * as THREE from 'three'

type Own = <T extends { dispose(): void }>(thing: T) => T
type Profile = [number, number][]

const v2 = (points: Profile) => points.map(([x, y]) => new THREE.Vector2(x, y))

/** How wide each piece stands: a pawn is plainly smaller than the rest. */
const WIDTH: Record<string, number> = { pawn: 0.18, rook: 0.245, knight: 0.235, bishop: 0.2, queen: 0.25, king: 0.26 }

const foot = (r: number): Profile => [[0, 0], [r * 0.96, 0], [r, 0.035], [r * 0.84, 0.075], [r * 0.88, 0.11], [r * 0.64, 0.14]]

const PROFILES: Record<string, Profile> = {
  pawn: [[0.085, 0.18], [0.06, 0.27], [0.115, 0.3], [0.065, 0.33], [0, 0.33]],
  rook: [[0.165, 0.18], [0.155, 0.44], [0.225, 0.5], [0.225, 0.56], [0, 0.56]],
  knight: [[0.17, 0.17], [0.19, 0.2], [0, 0.2]],
  bishop: [[0.105, 0.19], [0.065, 0.48], [0.13, 0.52], [0.07, 0.55], [0, 0.55]],
  queen: [[0.14, 0.19], [0.08, 0.6], [0.16, 0.65], [0.09, 0.69], [0.1, 0.76], [0.205, 0.94], [0.14, 0.94], [0.1, 0.9], [0, 0.9]],
  king: [[0.15, 0.2], [0.095, 0.68], [0.175, 0.73], [0.1, 0.77], [0.115, 0.86], [0.17, 1], [0.09, 1.04], [0, 1.04]],
}

/** The bishop's pointed hat, turned apart so it can carry the cut. */
const MITRE: Profile = [[0, 0.54], [0.08, 0.56], [0.128, 0.63], [0.14, 0.7], [0.118, 0.79], [0.068, 0.87], [0, 0.94]]

/** Where the accent ring sits on each. */
const COLLAR: Record<string, [number, number]> = {
  pawn: [0.11, 0.3], rook: [0.205, 0.48], knight: [0.19, 0.19], bishop: [0.128, 0.52], queen: [0.155, 0.65], king: [0.17, 0.73],
}

const x = (n: number) => (n - 50) * 0.0087
const y = (n: number) => (74 - n) * 0.0087

/** A flat outline on a 100 unit grid, cut out and rounded. */
function cutOut(start: [number, number], curves: number[][], depth: number, bevel: number) {
  const s = new THREE.Shape()
  s.moveTo(x(start[0]), y(start[1]))
  for (const [a, b, c, d, e, f] of curves as [number, number, number, number, number, number][]) {
    if (c === undefined) s.lineTo(x(a), y(b))
    else s.bezierCurveTo(x(a), y(b), x(c), y(d), x(e), y(f))
  }
  s.closePath()
  const geometry = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelSize: bevel * 0.6, bevelThickness: bevel, bevelSegments: 3, curveSegments: 10 })
  geometry.translate(0, 0, -depth / 2)
  return geometry
}

/** The same horse head as the flat piece, thick enough to read from above. */
const HEAD_DEPTH = 0.15
const HEAD_BEVEL = 0.045
const horse = () => cutOut([31, 74], [
  [31, 61, 40, 56, 48, 49], [43, 49, 39, 51, 35, 55], [29, 61, 17, 57, 18, 48], [20, 43, 26, 39, 29, 34],
  [32, 27, 37, 22, 44, 19], [46, 10], [56, 17], [71, 20, 79, 36, 77, 52], [76, 63, 72, 67, 71, 74],
], HEAD_DEPTH, HEAD_BEVEL)

/** A crest down the back of the neck, standing proud of the head. */
const mane = () => cutOut([50, 14], [
  [74, 13, 89, 32, 86, 52], [85, 63, 80, 69, 79, 74], [68, 74], [70, 66, 73, 60, 73, 52], [74, 36, 66, 24, 52, 21],
], 0.07, 0.02)

/** One block of the rook's battlements: a slice of a ring, standing up from y = 0. */
function merlon(height: number) {
  const half = THREE.MathUtils.degToRad(25)
  const s = new THREE.Shape()
  s.absarc(0, 0, 0.228, -half, half, false)
  s.absarc(0, 0, 0.13, half, -half, true)
  s.closePath()
  return new THREE.ExtrudeGeometry(s, { depth: height, bevelEnabled: false, curveSegments: 8 }).rotateX(-Math.PI / 2)
}

interface Look {
  body: THREE.MeshStandardMaterial
  accent: THREE.MeshStandardMaterial
  /** The shadowed floor inside a rook. */
  well: THREE.MeshStandardMaterial
  mitre: THREE.MeshStandardMaterial
}

export function createPieceKit(own: Own, env: THREE.Texture | null, lite: boolean) {
  const matte = (color: number, roughness: number, envMapIntensity = 0.25) =>
    own(new THREE.MeshStandardMaterial({ envMap: env, color, roughness, metalness: 0.05, envMapIntensity }))
  /** A faint edge of light, so a dark piece parts from a dark square. */
  const EDGE_LIGHT = 'totalEmissiveRadiance += vec3(0.7, 0.66, 0.85) * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.6) * 0.14;'
  const edged = (material: THREE.MeshStandardMaterial) => {
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${EDGE_LIGHT}`)
    }
    material.customProgramCacheKey = () => 'edged'
    return material
  }
  /** The bishop's diagonal cut, painted into the hat in the accent colour. */
  const cut = (material: THREE.MeshStandardMaterial, color: THREE.Color, edge: boolean) => {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.cutColor = { value: color }
      shader.vertexShader = `varying vec3 vPiece;\n${shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvPiece = position;')}`
      shader.fragmentShader = `uniform vec3 cutColor;\nvarying vec3 vPiece;\n${shader.fragmentShader
        .replace('#include <color_fragment>', '#include <color_fragment>\nif (abs(vPiece.y - 0.72 - vPiece.x * 0.9) < 0.04) diffuseColor.rgb = cutColor;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${edge ? EDGE_LIGHT : ''}`)}`
    }
    material.customProgramCacheKey = () => `cut:${edge}`
    return material
  }
  const look = (body: number, roughness: number, accent: number, well: number, dark: boolean): Look => {
    const trim = matte(accent, 0.62)
    return {
      body: dark ? edged(matte(body, roughness, 0.35)) : matte(body, roughness),
      accent: trim,
      well: matte(well, 0.85, 0),
      mitre: cut(matte(body, roughness, dark ? 0.35 : 0.25), trim.color, dark),
    }
  }
  const looks: Record<string, Look> = {
    w: look(0xe9dab9, 0.68, 0x87461d, 0x3a2111, false),
    b: look(0x302c3e, 0.62, 0xdcc498, 0x0f0d14, true),
  }

  const segments = lite ? 24 : 36
  const lathe = (points: Profile) => own(new THREE.LatheGeometry(v2(points), segments))
  const lathes = new Map(Object.entries(PROFILES).map(([type, top]) => [type, lathe([...foot(WIDTH[type]!), ...top])]))
  const mitre = lathe(MITRE)
  const horseGeometry = own(horse())
  const maneGeometry = own(mane())
  const ball = own(new THREE.SphereGeometry(1, 20, 14))
  const ring = own(new THREE.TorusGeometry(1, 0.15, 8, 32).rotateX(Math.PI / 2))
  const block = own(new THREE.BoxGeometry(1, 1, 1))
  const disc = own(new THREE.CylinderGeometry(1, 1, 1, segments))
  const point = own(new THREE.ConeGeometry(1, 1, 12))
  const wall = own(merlon(0.17))
  const cap = own(merlon(0.028))

  return function make(code: string) {
    const [color, type] = code.split(':') as [string, string]
    const { body, accent, well, mitre: hat } = looks[color]!
    const group = new THREE.Group()
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, px: number, py: number, pz: number, s: [number, number, number] = [1, 1, 1], parent: THREE.Object3D = group) => {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.set(px, py, pz)
      mesh.scale.set(...s)
      mesh.castShadow = true
      mesh.receiveShadow = true
      parent.add(mesh)
      return mesh
    }
    const bead = (r: number, material: THREE.Material, px: number, py: number, pz: number) => add(ball, material, px, py, pz, [r, r, r])
    add(lathes.get(type)!, body, 0, 0, 0)
    const [radius, height] = COLLAR[type]!
    add(ring, accent, 0, height, 0, [radius, radius * 0.8, radius])
    if (type === 'pawn') bead(0.115, body, 0, 0.42, 0)
    if (type === 'rook') {
      add(disc, well, 0, 0.565, 0, [0.14, 0.012, 0.14])
      // Four heavy blocks with the gaps facing front, back and sides.
      for (let i = 0; i < 4; i++) {
        const a = Math.PI / 4 + (i * Math.PI) / 2
        add(wall, body, 0, 0.56, 0).rotation.y = a
        if (color === 'b') add(cap, accent, 0, 0.73, 0).rotation.y = a
      }
    }
    if (type === 'knight') {
      const head = add(horseGeometry, body, 0, 0.19, 0, [1.08, 1.08, 1])
      head.rotation.y = -0.4
      add(maneGeometry, accent, 0, 0, 0, [1, 1, 1], head)
      const side = HEAD_DEPTH / 2 + HEAD_BEVEL
      for (const z of [-1, 1]) {
        add(point, body, -0.025, 0.575, z * 0.07, [0.05, 0.17, 0.05], head).rotation.z = 0.12
        add(ball, accent, -0.085, 0.39, z * side, [0.042, 0.042, 0.022], head)
      }
    }
    if (type === 'bishop') {
      add(mitre, hat, 0, 0, 0)
      bead(0.05, accent, 0, 0.965, 0)
    }
    if (type === 'queen') {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2
        const px = Math.sin(a) * 0.172
        const pz = Math.cos(a) * 0.172
        add(point, body, px, 1.015, pz, [0.05, 0.17, 0.05])
        bead(0.04, accent, px, 1.105, pz)
      }
      bead(0.09, body, 0, 0.93, 0)
    }
    if (type === 'king') {
      add(block, accent, 0, 1.19, 0, [0.095, 0.31, 0.095])
      add(block, accent, 0, 1.22, 0, [0.28, 0.095, 0.095])
    }
    return group
  }
}
