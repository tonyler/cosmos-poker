// Chess pieces turned on a lathe: polished gold against black obsidian with a ruby edge.
import * as THREE from 'three'

type Own = <T extends { dispose(): void }>(thing: T) => T

const v2 = (points: [number, number][]) => points.map(([x, y]) => new THREE.Vector2(x, y))

/** A wide foot, shared by every piece. */
const FOOT: [number, number][] = [[0, 0], [0.245, 0], [0.255, 0.035], [0.215, 0.075], [0.225, 0.11], [0.17, 0.14]]

const PROFILES: Record<string, [number, number][]> = {
  pawn: [[0.1, 0.19], [0.078, 0.32], [0.14, 0.35], [0.085, 0.39], [0, 0.39]],
  rook: [[0.15, 0.2], [0.135, 0.46], [0.195, 0.5], [0.2, 0.62], [0.13, 0.62], [0.12, 0.57], [0, 0.57]],
  knight: [[0.17, 0.17], [0.19, 0.2], [0, 0.2]],
  bishop: [[0.11, 0.2], [0.075, 0.45], [0.15, 0.49], [0.085, 0.53], [0.125, 0.61], [0.135, 0.68], [0.095, 0.78], [0, 0.86]],
  queen: [[0.13, 0.2], [0.08, 0.56], [0.165, 0.61], [0.09, 0.65], [0.1, 0.74], [0.18, 0.9], [0.1, 0.9], [0, 0.93]],
  king: [[0.14, 0.21], [0.09, 0.62], [0.175, 0.67], [0.1, 0.71], [0.115, 0.8], [0.165, 0.95], [0.08, 0.99], [0, 0.99]],
}

/** Where the accent ring sits on each. */
const COLLAR: Record<string, [number, number]> = {
  pawn: [0.135, 0.35], rook: [0.175, 0.48], knight: [0.19, 0.19], bishop: [0.145, 0.49], queen: [0.16, 0.61], king: [0.17, 0.67],
}

/** The same horse head as the flat piece, cut out and rounded. */
function horse() {
  const s = new THREE.Shape()
  const x = (n: number) => (n - 50) * 0.0087
  const y = (n: number) => (74 - n) * 0.0087
  const curve = (a: number, b: number, c: number, d: number, e: number, f: number) => s.bezierCurveTo(x(a), y(b), x(c), y(d), x(e), y(f))
  s.moveTo(x(33), y(74))
  curve(33, 61, 40, 56, 48, 49)
  curve(43, 49, 39, 50, 35, 54)
  curve(30, 59, 20, 56, 21, 49)
  curve(22, 45, 26, 41, 30, 35)
  curve(33, 28, 37, 23, 44, 20)
  s.lineTo(x(45), y(8))
  s.lineTo(x(54), y(17))
  curve(70, 20, 78, 36, 76, 52)
  curve(75, 63, 71, 67, 69, 74)
  s.closePath()
  const geometry = new THREE.ExtrudeGeometry(s, { depth: 0.11, bevelEnabled: true, bevelSize: 0.022, bevelThickness: 0.035, bevelSegments: 3, curveSegments: 10 })
  geometry.translate(0, 0, -0.055)
  return geometry
}

export function createPieceKit(own: Own, env: THREE.Texture | null, lite: boolean) {
  const metal = (p: THREE.MeshStandardMaterialParameters) => own(new THREE.MeshStandardMaterial({ envMap: env, ...p }))
  /** A rim of light so a piece reads against a square of its own tone. */
  const rim = (material: THREE.MeshStandardMaterial, color: string, strength: number) => {
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(${color}) * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.4) * ${strength.toFixed(2)};`)
    }
    material.customProgramCacheKey = () => `${color}:${strength}`
    return material
  }
  const looks: Record<string, { body: THREE.MeshStandardMaterial; accent: THREE.MeshStandardMaterial }> = {
    w: {
      body: rim(metal({ color: 0xdfa53c, metalness: lite ? 0.5 : 0.9, roughness: 0.3, emissive: 0x1c1001, envMapIntensity: 0.6 }), '1.0, 0.82, 0.42', 0.25),
      accent: metal({ color: 0xffe9ae, metalness: 0.8, roughness: 0.22, envMapIntensity: 0.7 }),
    },
    b: {
      body: rim(metal({ color: 0x141019, metalness: 0.6, roughness: 0.18, envMapIntensity: 0.75 }), '0.55, 0.38, 1.0', 0.65),
      accent: metal({ color: 0x8b63ff, metalness: 0.6, roughness: 0.25, emissive: 0x1e0a4a }),
    },
  }

  const lathes = new Map(Object.entries(PROFILES).map(([type, top]) => [type, own(new THREE.LatheGeometry(v2([...FOOT, ...top]), lite ? 20 : 36))]))
  const horseGeometry = own(horse())
  const ball = own(new THREE.SphereGeometry(1, 20, 14))
  const ring = own(new THREE.TorusGeometry(1, 0.11, 8, 32).rotateX(Math.PI / 2))
  const block = own(new THREE.BoxGeometry(1, 1, 1))
  const spike = own(new THREE.ConeGeometry(0.035, 0.13, 8))

  /** `mine` faces away from the chair, the other side faces it. */
  return function make(code: string, mine: boolean) {
    const [color, type] = code.split(':') as [string, string]
    const look = looks[color]!
    const group = new THREE.Group()
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, s: [number, number, number] = [1, 1, 1]) => {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.set(x, y, z)
      mesh.scale.set(...s)
      mesh.castShadow = true
      mesh.receiveShadow = true
      group.add(mesh)
      return mesh
    }
    add(lathes.get(type)!, look.body, 0, 0, 0)
    const [radius, height] = COLLAR[type]!
    add(ring, look.accent, 0, height, 0, [radius, radius * 0.7, radius])
    if (type === 'pawn') add(ball, look.body, 0, 0.48, 0, [0.12, 0.12, 0.12])
    if (type === 'rook') {
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2
        add(block, look.body, Math.cos(a) * 0.162, 0.66, Math.sin(a) * 0.162, [0.075, 0.09, 0.075]).rotation.y = -a
      }
    }
    if (type === 'knight') {
      const head = add(horseGeometry, look.body, 0, 0.19, 0)
      head.rotation.y = mine ? -0.55 : 0.55
      for (const side of [-1, 1]) {
        const eye = new THREE.Mesh(ball, look.accent)
        eye.position.set(-0.09, 0.39, side * 0.095)
        eye.scale.setScalar(0.028)
        head.add(eye)
      }
    }
    if (type === 'bishop') add(ball, look.accent, 0, 0.9, 0, [0.048, 0.048, 0.048])
    if (type === 'queen') {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2
        add(spike, look.accent, Math.cos(a) * 0.145, 0.95, Math.sin(a) * 0.145)
      }
      add(ball, look.accent, 0, 0.98, 0, [0.065, 0.065, 0.065])
    }
    if (type === 'king') {
      add(block, look.accent, 0, 1.11, 0, [0.055, 0.23, 0.055])
      add(block, look.accent, 0, 1.13, 0, [0.17, 0.055, 0.055])
    }
    return group
  }
}
