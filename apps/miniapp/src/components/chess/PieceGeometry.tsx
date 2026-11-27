import { useMemo } from 'react'
import * as THREE from 'three'
import type { ChessPieceType, ChessColor } from '../../types/chess.js'

// White: cool crystal/alabaster — high clearcoat, slight lavender tint
// Black: dark obsidian/metallic — high metalness, deep purple-black
function PieceMaterial({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  const isWhite = color === 'white'
  return (
    <meshPhysicalMaterial
      color={isWhite ? '#dde6ff' : '#12102c'}
      metalness={isWhite ? 0.06 : 0.70}
      roughness={isWhite ? 0.16 : 0.20}
      clearcoat={isWhite ? 1.0 : 0.45}
      clearcoatRoughness={isWhite ? 0.08 : 0.18}
      emissive={inCheck ? '#ff2200' : (isWhite ? '#1828a0' : '#3010c0')}
      emissiveIntensity={inCheck ? 0.55 : 0.05}
    />
  )
}

function BaseDisk({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  return (
    <mesh position={[0, 0.075, 0]} castShadow>
      <cylinderGeometry args={[0.38, 0.42, 0.15, 32]} />
      <PieceMaterial color={color} inCheck={inCheck} />
    </mesh>
  )
}

export function Pawn({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      <mesh position={[0, 0.44, 0]} castShadow>
        <cylinderGeometry args={[0.11, 0.17, 0.52, 28]} />
        <PieceMaterial color={color} />
      </mesh>
      <mesh position={[0, 0.80, 0]} castShadow>
        <sphereGeometry args={[0.21, 28, 28]} />
        <PieceMaterial color={color} />
      </mesh>
    </group>
  )
}

export function Rook({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  const battlements = useMemo(() =>
    [0, 1, 2, 3].map((i) => {
      const angle = (i * Math.PI) / 2
      return { x: Math.cos(angle) * 0.22, z: Math.sin(angle) * 0.22 }
    }), [])

  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      <mesh position={[0, 0.53, 0]} castShadow>
        <cylinderGeometry args={[0.26, 0.31, 0.72, 28]} />
        <PieceMaterial color={color} />
      </mesh>
      <mesh position={[0, 0.92, 0]} castShadow>
        <cylinderGeometry args={[0.31, 0.27, 0.10, 28]} />
        <PieceMaterial color={color} />
      </mesh>
      {battlements.map((b, i) => (
        <mesh key={i} position={[b.x, 1.02, b.z]} castShadow>
          <boxGeometry args={[0.13, 0.19, 0.13]} />
          <PieceMaterial color={color} />
        </mesh>
      ))}
    </group>
  )
}

export function Bishop({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      <mesh position={[0, 0.44, 0]} castShadow>
        <cylinderGeometry args={[0.10, 0.16, 0.54, 28]} />
        <PieceMaterial color={color} />
      </mesh>
      <mesh position={[0, 0.72, 0]} castShadow>
        <torusGeometry args={[0.13, 0.05, 14, 28]} />
        <PieceMaterial color={color} />
      </mesh>
      <mesh position={[0, 0.97, 0]} castShadow>
        <coneGeometry args={[0.15, 0.44, 28]} />
        <PieceMaterial color={color} />
      </mesh>
      <mesh position={[0, 1.26, 0]} castShadow>
        <sphereGeometry args={[0.07, 16, 16]} />
        <PieceMaterial color={color} />
      </mesh>
    </group>
  )
}

export function Knight({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  const extrudeGeo = useMemo(() => {
    const shape = new THREE.Shape()
    shape.moveTo(-0.14, 0)
    shape.lineTo(0.14, 0)
    shape.lineTo(0.14, 0.14)
    shape.quadraticCurveTo(0.32, 0.22, 0.30, 0.44)
    shape.quadraticCurveTo(0.42, 0.56, 0.34, 0.74)
    shape.quadraticCurveTo(0.44, 0.84, 0.30, 0.92)
    shape.quadraticCurveTo(0.18, 1.00, -0.02, 0.96)
    shape.quadraticCurveTo(-0.22, 0.90, -0.22, 0.76)
    shape.quadraticCurveTo(-0.32, 0.62, -0.22, 0.48)
    shape.quadraticCurveTo(-0.26, 0.32, -0.24, 0.16)
    shape.lineTo(-0.14, 0)
    return new THREE.ExtrudeGeometry(shape, {
      depth: 0.16,
      bevelEnabled: true,
      bevelThickness: 0.03,
      bevelSize: 0.03,
      bevelSegments: 3,
    })
  }, [])

  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      <mesh geometry={extrudeGeo} position={[-0.12, 0.18, -0.08]} rotation={[-Math.PI / 2, 0, 0]} castShadow>
        <PieceMaterial color={color} />
      </mesh>
    </group>
  )
}

export function Queen({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  const latheGeo = useMemo(() => {
    const pts = [
      new THREE.Vector2(0.36, 0.00),
      new THREE.Vector2(0.30, 0.09),
      new THREE.Vector2(0.16, 0.30),
      new THREE.Vector2(0.20, 0.50),
      new THREE.Vector2(0.12, 0.72),
      new THREE.Vector2(0.24, 0.92),
      new THREE.Vector2(0.28, 1.04),
      new THREE.Vector2(0.08, 1.12),
      new THREE.Vector2(0.20, 1.22),
      new THREE.Vector2(0.08, 1.32),
    ]
    return new THREE.LatheGeometry(pts, 40)
  }, [])

  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      <mesh geometry={latheGeo} position={[0, 0.075, 0]} castShadow>
        <PieceMaterial color={color} />
      </mesh>
      <mesh position={[0, 1.48, 0]} castShadow>
        <sphereGeometry args={[0.11, 18, 18]} />
        <PieceMaterial color={color} />
      </mesh>
    </group>
  )
}

export function King({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  const latheGeo = useMemo(() => {
    const pts = [
      new THREE.Vector2(0.36, 0.00),
      new THREE.Vector2(0.30, 0.09),
      new THREE.Vector2(0.16, 0.30),
      new THREE.Vector2(0.20, 0.50),
      new THREE.Vector2(0.12, 0.72),
      new THREE.Vector2(0.26, 0.92),
      new THREE.Vector2(0.26, 1.08),
      new THREE.Vector2(0.05, 1.08),
    ]
    return new THREE.LatheGeometry(pts, 40)
  }, [])

  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      <mesh geometry={latheGeo} position={[0, 0.075, 0]} castShadow>
        <PieceMaterial color={color} />
      </mesh>
      {/* cross vertical */}
      <mesh position={[0, 1.30, 0]} castShadow>
        <boxGeometry args={[0.07, 0.38, 0.07]} />
        <PieceMaterial color={color} inCheck={inCheck} />
      </mesh>
      {/* cross horizontal */}
      <mesh position={[0, 1.40, 0]} castShadow>
        <boxGeometry args={[0.24, 0.07, 0.07]} />
        <PieceMaterial color={color} />
      </mesh>
    </group>
  )
}

const PIECE_COMPONENTS = { pawn: Pawn, rook: Rook, knight: Knight, bishop: Bishop, queen: Queen, king: King }

export function PieceGeometry({ type, color, inCheck }: { type: ChessPieceType; color: ChessColor; inCheck?: boolean }) {
  const Component = PIECE_COMPONENTS[type]
  return <Component color={color} inCheck={inCheck} />
}
