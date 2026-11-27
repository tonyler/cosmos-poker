import { useMemo } from 'react'
import * as THREE from 'three'
import type { ChessPieceType, ChessColor } from '../../types/chess.js'

const IVORY = '#f0e6d3'
const WALNUT = '#3a2520'

interface Props {
  type: ChessPieceType
  color: ChessColor
  inCheck?: boolean
}

function PieceMaterial({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  const baseColor = color === 'white' ? IVORY : WALNUT
  return (
    <meshStandardMaterial
      color={baseColor}
      metalness={0.3}
      roughness={0.6}
      emissive={inCheck ? '#ff2200' : '#000000'}
      emissiveIntensity={inCheck ? 0.4 : 0}
    />
  )
}

function BaseDisk({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  return (
    <mesh position={[0, 0.075, 0]}>
      <cylinderGeometry args={[0.38, 0.42, 0.15, 24]} />
      <PieceMaterial color={color} inCheck={inCheck} />
    </mesh>
  )
}

export function Pawn({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      {/* stem */}
      <mesh position={[0, 0.42, 0]}>
        <cylinderGeometry args={[0.13, 0.18, 0.5, 20]} />
        <PieceMaterial color={color} />
      </mesh>
      {/* head */}
      <mesh position={[0, 0.78, 0]}>
        <sphereGeometry args={[0.22, 20, 20]} />
        <PieceMaterial color={color} />
      </mesh>
    </group>
  )
}

export function Rook({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  // battlements as small boxes at 4 compass positions
  const battlements = useMemo(() => {
    return [0, 1, 2, 3].map((i) => {
      const angle = (i * Math.PI) / 2
      const x = Math.cos(angle) * 0.22
      const z = Math.sin(angle) * 0.22
      return { x, z }
    })
  }, [])

  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      {/* body */}
      <mesh position={[0, 0.52, 0]}>
        <cylinderGeometry args={[0.28, 0.32, 0.7, 20]} />
        <PieceMaterial color={color} />
      </mesh>
      {/* top ring */}
      <mesh position={[0, 0.9, 0]}>
        <cylinderGeometry args={[0.32, 0.28, 0.1, 20]} />
        <PieceMaterial color={color} />
      </mesh>
      {/* battlements */}
      {battlements.map((b, i) => (
        <mesh key={i} position={[b.x, 1.0, b.z]}>
          <boxGeometry args={[0.14, 0.18, 0.14]} />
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
      {/* lower stem */}
      <mesh position={[0, 0.42, 0]}>
        <cylinderGeometry args={[0.11, 0.17, 0.52, 20]} />
        <PieceMaterial color={color} />
      </mesh>
      {/* collar */}
      <mesh position={[0, 0.7, 0]}>
        <torusGeometry args={[0.14, 0.05, 10, 20]} />
        <PieceMaterial color={color} />
      </mesh>
      {/* mitre */}
      <mesh position={[0, 0.95, 0]}>
        <coneGeometry args={[0.16, 0.42, 20]} />
        <PieceMaterial color={color} />
      </mesh>
      {/* tip */}
      <mesh position={[0, 1.22, 0]}>
        <sphereGeometry args={[0.06, 12, 12]} />
        <PieceMaterial color={color} />
      </mesh>
    </group>
  )
}

export function Knight({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  const extrudeGeo = useMemo(() => {
    // Simplified horse-head silhouette
    const shape = new THREE.Shape()
    shape.moveTo(-0.12, 0)
    shape.lineTo(0.14, 0)
    shape.lineTo(0.14, 0.12)
    shape.quadraticCurveTo(0.3, 0.2, 0.28, 0.42)
    shape.quadraticCurveTo(0.38, 0.52, 0.32, 0.7)
    shape.quadraticCurveTo(0.42, 0.78, 0.3, 0.88)
    shape.quadraticCurveTo(0.2, 0.96, 0.0, 0.92)
    shape.quadraticCurveTo(-0.18, 0.88, -0.2, 0.74)
    shape.quadraticCurveTo(-0.3, 0.6, -0.2, 0.46)
    shape.quadraticCurveTo(-0.24, 0.3, -0.22, 0.14)
    shape.lineTo(-0.12, 0)

    return new THREE.ExtrudeGeometry(shape, {
      depth: 0.14,
      bevelEnabled: true,
      bevelThickness: 0.02,
      bevelSize: 0.02,
      bevelSegments: 2,
    })
  }, [])

  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      {/* extruded horse head, centered and elevated */}
      <mesh
        geometry={extrudeGeo}
        position={[-0.11, 0.18, -0.07]}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <PieceMaterial color={color} />
      </mesh>
    </group>
  )
}

export function Queen({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  const latheGeo = useMemo(() => {
    // Crown profile points revolved around Y
    const points = [
      new THREE.Vector2(0.38, 0),
      new THREE.Vector2(0.32, 0.08),
      new THREE.Vector2(0.18, 0.28),
      new THREE.Vector2(0.22, 0.48),
      new THREE.Vector2(0.14, 0.7),
      new THREE.Vector2(0.26, 0.9),
      new THREE.Vector2(0.3, 1.0),
      new THREE.Vector2(0.09, 1.08),
      new THREE.Vector2(0.22, 1.18),
      new THREE.Vector2(0.1, 1.28),
    ]
    return new THREE.LatheGeometry(points, 32)
  }, [])

  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      <mesh geometry={latheGeo} position={[0, 0.075, 0]}>
        <PieceMaterial color={color} />
      </mesh>
      {/* orb at top */}
      <mesh position={[0, 1.44, 0]}>
        <sphereGeometry args={[0.1, 14, 14]} />
        <PieceMaterial color={color} />
      </mesh>
    </group>
  )
}

export function King({ color, inCheck }: { color: ChessColor; inCheck?: boolean }) {
  const latheGeo = useMemo(() => {
    const points = [
      new THREE.Vector2(0.38, 0),
      new THREE.Vector2(0.32, 0.08),
      new THREE.Vector2(0.18, 0.28),
      new THREE.Vector2(0.22, 0.48),
      new THREE.Vector2(0.14, 0.7),
      new THREE.Vector2(0.28, 0.9),
      new THREE.Vector2(0.28, 1.05),
      new THREE.Vector2(0.05, 1.05),
    ]
    return new THREE.LatheGeometry(points, 32)
  }, [])

  return (
    <group>
      <BaseDisk color={color} inCheck={inCheck} />
      <mesh geometry={latheGeo} position={[0, 0.075, 0]}>
        <PieceMaterial color={color} />
      </mesh>
      {/* cross vertical */}
      <mesh position={[0, 1.26, 0]}>
        <boxGeometry args={[0.08, 0.36, 0.08]} />
        <PieceMaterial color={color} inCheck={inCheck} />
      </mesh>
      {/* cross horizontal */}
      <mesh position={[0, 1.37, 0]}>
        <boxGeometry args={[0.26, 0.08, 0.08]} />
        <PieceMaterial color={color} />
      </mesh>
    </group>
  )
}

const PIECE_COMPONENTS = { pawn: Pawn, rook: Rook, knight: Knight, bishop: Bishop, queen: Queen, king: King }

export function PieceGeometry({ type, color, inCheck }: Props) {
  const Component = PIECE_COMPONENTS[type]
  return <Component color={color} inCheck={inCheck} />
}
