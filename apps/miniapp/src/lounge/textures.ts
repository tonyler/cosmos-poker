// Canvas-drawn artwork for the lounge scene: MEOW's cat-eared cards, chips and felt.
import { CanvasTexture, SRGBColorSpace } from 'three'

export const INK = '#0e0b11'
export const IVORY = '#f6eedd'
export const BRASS = '#e8b64a'
export const CORAL = '#b80f2c'
export const TEAL = '#0b6b4c'

type Draw = (g: CanvasRenderingContext2D, w: number, h: number) => void

export function canvasTexture(w: number, h: number, draw: Draw): CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  draw(canvas.getContext('2d')!, w, h)
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 4
  return texture
}

export type Suit = 'spade' | 'heart' | 'diamond' | 'club'

function suitPath(g: CanvasRenderingContext2D, suit: Suit, x: number, y: number, s: number) {
  g.beginPath()
  if (suit === 'diamond') {
    g.moveTo(x, y - s)
    g.quadraticCurveTo(x + s * 0.3, y - s * 0.35, x + s * 0.72, y)
    g.quadraticCurveTo(x + s * 0.3, y + s * 0.35, x, y + s)
    g.quadraticCurveTo(x - s * 0.3, y + s * 0.35, x - s * 0.72, y)
    g.quadraticCurveTo(x - s * 0.3, y - s * 0.35, x, y - s)
  } else if (suit === 'heart') {
    g.moveTo(x, y + s * 0.85)
    g.bezierCurveTo(x - s * 1.4, y - s * 0.1, x - s * 0.65, y - s * 1.25, x, y - s * 0.4)
    g.bezierCurveTo(x + s * 0.65, y - s * 1.25, x + s * 1.4, y - s * 0.1, x, y + s * 0.85)
  } else if (suit === 'spade') {
    g.moveTo(x, y - s)
    g.bezierCurveTo(x + s * 1.4, y + s * 0.05, x + s * 0.65, y + s * 1.05, x, y + s * 0.35)
    g.bezierCurveTo(x - s * 0.65, y + s * 1.05, x - s * 1.4, y + s * 0.05, x, y - s)
    g.moveTo(x, y + s * 0.25)
    g.lineTo(x + s * 0.32, y + s)
    g.lineTo(x - s * 0.32, y + s)
  } else {
    for (const [dx, dy] of [[0, -0.48], [-0.48, 0.18], [0.48, 0.18]]) {
      g.moveTo(x + dx * s + s * 0.42, y + dy * s)
      g.arc(x + dx * s, y + dy * s, s * 0.42, 0, Math.PI * 2)
    }
    g.moveTo(x, y)
    g.lineTo(x + s * 0.32, y + s)
    g.lineTo(x - s * 0.32, y + s)
  }
  g.fill()
}

/** MEOW's mark: a round face with two ears. */
export function catHead(g: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string, face: string) {
  g.fillStyle = fill
  g.beginPath()
  g.moveTo(x - r * 0.95, y - r * 0.15)
  g.lineTo(x - r * 0.82, y - r * 1.2)
  g.lineTo(x - r * 0.2, y - r * 0.82)
  g.quadraticCurveTo(x, y - r * 0.9, x + r * 0.2, y - r * 0.82)
  g.lineTo(x + r * 0.82, y - r * 1.2)
  g.lineTo(x + r * 0.95, y - r * 0.15)
  g.bezierCurveTo(x + r * 1.05, y + r * 1.1, x - r * 1.05, y + r * 1.1, x - r * 0.95, y - r * 0.15)
  g.fill()
  g.fillStyle = face
  for (const side of [-1, 1]) {
    g.beginPath()
    g.ellipse(x + side * r * 0.38, y - r * 0.04, r * 0.1, r * 0.17, 0, 0, Math.PI * 2)
    g.fill()
  }
  g.beginPath()
  g.moveTo(x - r * 0.12, y + r * 0.28)
  g.lineTo(x + r * 0.12, y + r * 0.28)
  g.lineTo(x, y + r * 0.44)
  g.fill()
  g.strokeStyle = face
  g.lineWidth = Math.max(1, r * 0.045)
  for (const side of [-1, 1]) {
    for (const tilt of [-0.08, 0.14]) {
      g.beginPath()
      g.moveTo(x + side * r * 0.32, y + r * 0.4)
      g.lineTo(x + side * r * 0.92, y + r * (0.36 + tilt))
      g.stroke()
    }
  }
}

export function cardFace(rank: string, suit: Suit) {
  const color = suit === 'heart' || suit === 'diamond' ? '#c8102e' : INK
  return canvasTexture(360, 504, (g, w, h) => {
    g.fillStyle = IVORY
    g.fillRect(0, 0, w, h)
    g.strokeStyle = 'rgba(29,16,36,0.14)'
    g.lineWidth = 3
    g.strokeRect(20, 20, w - 40, h - 40)
    const corner = () => {
      g.fillStyle = color
      g.textAlign = 'center'
      g.font = '700 92px "Fredoka", system-ui, sans-serif'
      g.fillText(rank, 66, 112)
      suitPath(g, suit, 66, 156, 30)
    }
    corner()
    g.save()
    g.translate(w, h)
    g.rotate(Math.PI)
    corner()
    g.restore()
    suitPath(g, suit, w / 2, h / 2, 100)
  })
}

export function cardBack() {
  return canvasTexture(360, 504, (g, w, h) => {
    g.fillStyle = IVORY
    g.fillRect(0, 0, w, h)
    g.fillStyle = '#0e0b11'
    g.fillRect(18, 18, w - 36, h - 36)
    g.save()
    g.beginPath()
    g.rect(32, 32, w - 64, h - 64)
    g.clip()
    g.strokeStyle = 'rgba(217,169,74,0.45)'
    g.lineWidth = 2
    for (let i = -h; i < w + h; i += 38) {
      g.beginPath()
      g.moveTo(i, 0)
      g.lineTo(i + h, h)
      g.moveTo(i, h)
      g.lineTo(i + h, 0)
      g.stroke()
    }
    g.restore()
    g.fillStyle = '#0e0b11'
    g.beginPath()
    g.arc(w / 2, h / 2, 96, 0, Math.PI * 2)
    g.fill()
    g.strokeStyle = BRASS
    g.lineWidth = 7
    g.stroke()
    catHead(g, w / 2, h / 2 + 10, 58, BRASS, '#0e0b11')
  })
}

export function chipTop(base: string, accent: string) {
  return canvasTexture(256, 256, (g, w) => {
    const c = w / 2
    g.fillStyle = base
    g.fillRect(0, 0, w, w)
    g.fillStyle = accent
    for (let i = 0; i < 6; i++) {
      g.beginPath()
      g.moveTo(c, c)
      g.arc(c, c, c, (i * Math.PI) / 3, (i * Math.PI) / 3 + 0.34)
      g.fill()
    }
    g.fillStyle = base
    g.beginPath()
    g.arc(c, c, c * 0.68, 0, Math.PI * 2)
    g.fill()
    g.strokeStyle = accent
    g.lineWidth = 6
    g.stroke()
    catHead(g, c, c + 8, 40, accent, base)
  })
}

export function chipEdge(base: string, accent: string) {
  return canvasTexture(384, 32, (g, w, h) => {
    g.fillStyle = base
    g.fillRect(0, 0, w, h)
    g.fillStyle = accent
    for (let i = 0; i < 6; i++) g.fillRect(i * 64 + 6, 5, 22, h - 10)
  })
}

export function felt() {
  return canvasTexture(1024, 1024, (g, w) => {
    const c = w / 2
    const glow = g.createRadialGradient(c, c * 1.1, 40, c, c, c)
    glow.addColorStop(0, '#17996a')
    glow.addColorStop(0.62, '#0a4c36')
    glow.addColorStop(1, '#02110c')
    g.fillStyle = glow
    g.fillRect(0, 0, w, w)
    // Deterministic speckle reads as woven cloth.
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (let i = 0; i < 9000; i++) {
      g.fillStyle = random() > 0.5 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.07)'
      g.fillRect(random() * w, random() * w, 2, 2)
    }
    g.strokeStyle = 'rgba(246,200,96,0.75)'
    g.lineWidth = 4
    g.beginPath()
    g.arc(c, c, c * 0.8, 0, Math.PI * 2)
    g.stroke()
    g.lineWidth = 2
    g.setLineDash([3, 14])
    g.beginPath()
    g.arc(c, c, c * 0.75, 0, Math.PI * 2)
    g.stroke()
    g.setLineDash([])
    g.fillStyle = 'rgba(232,193,110,0.42)'
    for (let i = 0; i < 4; i++) {
      g.save()
      g.translate(c, c)
      g.rotate((i * Math.PI) / 2 + Math.PI / 4)
      suitPath(g, 'spade', 0, c * 0.66, 26)
      g.restore()
    }
  })
}

export function checkerboard() {
  return canvasTexture(512, 512, (g, w) => {
    const size = w / 8
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        g.fillStyle = (row + col) % 2 ? '#4a2f86' : '#efe2c6'
        g.fillRect(col * size, row * size, size, size)
      }
    }
  })
}

export function softShadow() {
  return canvasTexture(256, 256, (g, w) => {
    const c = w / 2
    const shade = g.createRadialGradient(c, c, 0, c, c, c)
    shade.addColorStop(0, 'rgba(0,0,0,0.75)')
    shade.addColorStop(0.55, 'rgba(0,0,0,0.5)')
    shade.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = shade
    g.fillRect(0, 0, w, w)
  })
}
