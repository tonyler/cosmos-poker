import { useRef, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { PieceGeometry } from './PieceGeometry.js'
import type { FenPiece } from '../../lib/fen.js'
import { squareTo3D } from '../../lib/fen.js'
import type { ChessColor } from '../../types/chess.js'

interface Props {
  piece: FenPiece
  myColor: ChessColor
  isSelected: boolean
  inCheck: boolean
  isCapturing: boolean
  onClick: () => void
}

export function Piece3D({ piece, myColor, isSelected, inCheck, isCapturing, onClick }: Props) {
  const groupRef = useRef<THREE.Group>(null!)
  const target = squareTo3D(piece.square, myColor)
  const targetVec = useRef(new THREE.Vector3(...target))
  const opacity = useRef(1)
  const scale = useRef(1)
  const initialized = useRef(false)

  // Update target when square changes
  useEffect(() => {
    const [x, y, z] = squareTo3D(piece.square, myColor)
    targetVec.current.set(x, y, z)
  }, [piece.square, myColor])

  // Initialize position immediately (no animation on first render)
  useEffect(() => {
    if (!initialized.current && groupRef.current) {
      const [x, y, z] = squareTo3D(piece.square, myColor)
      groupRef.current.position.set(x, y, z)
      initialized.current = true
    }
  })

  useFrame((_, delta) => {
    const mesh = groupRef.current
    if (!mesh) return

    // Smooth lerp to target position
    mesh.position.lerp(targetVec.current, 1 - Math.pow(0.001, delta))

    // Slight hover when selected
    const targetY = isSelected ? 0.3 : 0
    mesh.position.y = mesh.position.y + (targetY - mesh.position.y) * (1 - Math.pow(0.01, delta))

    // Capture fade out
    if (isCapturing) {
      opacity.current = Math.max(0, opacity.current - delta * 4)
      scale.current = Math.max(0.1, scale.current - delta * 4)
      mesh.scale.setScalar(scale.current)
    }
  })

  return (
    <group ref={groupRef} onClick={event => { event.stopPropagation(); onClick() }}>
      <PieceGeometry type={piece.type} color={piece.color} inCheck={inCheck} />
    </group>
  )
}
