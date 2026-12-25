// Short bursts of sparks, confetti and rings. Everything here is decoration.
import * as THREE from 'three'

type Tween = (duration: number, step: (k: number) => void, delay?: number, done?: () => void) => void

export function createBursts(scene: THREE.Scene, tween: Tween, still: boolean) {
  const spark = new THREE.OctahedronGeometry(0.055)
  const flake = new THREE.PlaneGeometry(0.1, 0.16)
  const hoop = new THREE.TorusGeometry(1, 0.035, 6, 56)
  const tint = (color: number, strength = 1) => {
    const material = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })
    material.color.multiplyScalar(strength)
    return material
  }
  const paints = [0xffc93c, 0xff6f7d, 0x45e0ac, 0xa98bff, 0xfff8ec].map((c) => tint(c))
  const gold = tint(0xe8b54a)
  const owned = [spark, flake, hoop, gold, ...paints]

  /** A tiny fixed scatter, so every burst looks alive without real randomness. */
  const scatter = (i: number, salt: number) => ((Math.sin(i * 127.1 + salt * 311.7) * 43758.5453) % 1 + 1) % 1

  function fly(geometry: THREE.BufferGeometry, material: THREE.Material, from: THREE.Vector3, velocity: THREE.Vector3, gravity: number, duration: number, delay: number, i: number) {
    const bit = new THREE.Mesh(geometry, material)
    bit.visible = false
    scene.add(bit)
    const seconds = duration / 1000
    tween(duration, (k) => {
      const t = k * seconds
      bit.visible = true
      bit.position.copy(from).addScaledVector(velocity, t)
      bit.position.y += -gravity * t * t / 2
      bit.rotation.set(k * (6 + i % 5), k * (4 + i % 3), i)
      bit.scale.setScalar(1 - Math.max(0, k - 0.7) / 0.3)
    }, delay, () => scene.remove(bit))
  }

  return {
    sparks(at: THREE.Vector3, delay = 0, count = 12, reach = 1) {
      if (still) return
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + scatter(i, 1)
        const out = (0.5 + scatter(i, 2) * 0.9) * reach
        fly(spark, gold, at, new THREE.Vector3(Math.cos(a) * out, 1.2 + scatter(i, 3) * 1.6, Math.sin(a) * out), 6, 620, delay, i)
      }
    },
    confetti(at: THREE.Vector3, delay = 0) {
      if (still) return
      for (let i = 0; i < 46; i++) {
        const a = scatter(i, 4) * Math.PI * 2
        const out = 0.2 + scatter(i, 5) * 1.1
        fly(flake, paints[i % paints.length]!, at, new THREE.Vector3(Math.cos(a) * out, 2.4 + scatter(i, 6) * 2, Math.sin(a) * out * 0.7), 4.4, 1500 + scatter(i, 7) * 500, delay + (i % 8) * 25, i)
      }
    },
    /** A thin ring racing across the felt. */
    shockwave(at: THREE.Vector3, color: number, delay = 0, size = 1.8) {
      if (still) return
      const material = new THREE.MeshBasicMaterial({ color, transparent: true })
      const ring = new THREE.Mesh(hoop, material)
      ring.rotation.x = Math.PI / 2
      ring.position.copy(at).setY(0.05)
      ring.visible = false
      scene.add(ring)
      tween(560, (k) => {
        ring.visible = true
        ring.scale.setScalar(0.25 + (1 - (1 - k) ** 3) * size)
        material.opacity = 0.7 * (1 - k)
      }, delay, () => { scene.remove(ring); material.dispose() })
    },
    dispose() {
      for (const thing of owned) thing.dispose()
    },
  }
}
