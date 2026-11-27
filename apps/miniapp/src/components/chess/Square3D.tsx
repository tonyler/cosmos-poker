import { useMemo } from 'react'
import * as THREE from 'three'

type HighlightState = 'none' | 'selected' | 'legal-move' | 'last-move' | 'check'

interface Props {
  position: [number, number, number]
  isLight: boolean
  highlight: HighlightState
  onClick: () => void
}

const LIGHT_COLOR = new THREE.Color('#d4b483')
const DARK_COLOR = new THREE.Color('#8b5e3c')

function getHighlightColor(isLight: boolean, highlight: HighlightState): THREE.Color {
  switch (highlight) {
    case 'selected': return new THREE.Color('#f6f669').multiplyScalar(0.85)
    case 'last-move': return new THREE.Color(isLight ? '#cdd16f' : '#aaa23a')
    case 'check': return new THREE.Color('#ff4444')
    case 'legal-move':
    case 'none': return isLight ? LIGHT_COLOR : DARK_COLOR
  }
}

export function Square3D({ position, isLight, highlight, onClick }: Props) {
  const color = useMemo(() => getHighlightColor(isLight, highlight), [isLight, highlight])

  return (
    <group position={position}>
      {/* Board square */}
      <mesh receiveShadow>
        <boxGeometry args={[1, 0.08, 1]} />
        <meshStandardMaterial color={color} roughness={0.9} metalness={0.0} />
      </mesh>
      {/* Invisible click target (slightly above) */}
      <mesh position={[0, 0.08, 0]} onClick={onClick}>
        <planeGeometry args={[1, 1]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
      {/* Legal move indicator dot */}
      {highlight === 'legal-move' && (
        <mesh position={[0, 0.09, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.14, 0.2, 24]} />
          <meshBasicMaterial color="#000000" transparent opacity={0.22} side={THREE.DoubleSide} />
        </mesh>
      )}
    </group>
  )
}
