import { useMemo } from 'react'
import * as THREE from 'three'

type HighlightState = 'none' | 'selected' | 'legal-move' | 'last-move' | 'check'

interface Props {
  position: [number, number, number]
  isLight: boolean
  highlight: HighlightState
  onClick: () => void
}

// Cool silver-blue light squares, deep midnight dark squares
const LIGHT_COLOR = new THREE.Color('#9aaabb')
const DARK_COLOR = new THREE.Color('#1c2040')

interface SquareMat {
  color: THREE.Color
  emissive: THREE.Color
  emissiveIntensity: number
}

function getSquareMat(isLight: boolean, highlight: HighlightState): SquareMat {
  const none: SquareMat = {
    color: isLight ? LIGHT_COLOR : DARK_COLOR,
    emissive: new THREE.Color('#000000'),
    emissiveIntensity: 0,
  }
  switch (highlight) {
    case 'selected':
      return { color: new THREE.Color('#5b21b6'), emissive: new THREE.Color('#7c3aed'), emissiveIntensity: 0.55 }
    case 'last-move':
      return { color: new THREE.Color(isLight ? '#5566aa' : '#2a3366'), emissive: new THREE.Color('#000000'), emissiveIntensity: 0 }
    case 'check':
      return { color: new THREE.Color('#7f1d1d'), emissive: new THREE.Color('#dc2626'), emissiveIntensity: 0.5 }
    default:
      return none
  }
}

export function Square3D({ position, isLight, highlight, onClick }: Props) {
  const mat = useMemo(() => getSquareMat(isLight, highlight), [isLight, highlight])

  return (
    <group position={position}>
      {/* Square surface — slightly reflective */}
      <mesh receiveShadow>
        <boxGeometry args={[1, 0.08, 1]} />
        <meshPhysicalMaterial
          color={mat.color}
          roughness={0.18}
          metalness={0.25}
          emissive={mat.emissive}
          emissiveIntensity={mat.emissiveIntensity}
          clearcoat={0.3}
          clearcoatRoughness={0.2}
        />
      </mesh>

      {/* Invisible click target */}
      <mesh position={[0, 0.08, 0]} onClick={onClick}>
        <planeGeometry args={[1, 1]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>

      {/* Legal move — solid violet dot */}
      {highlight === 'legal-move' && (
        <mesh position={[0, 0.09, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.16, 24]} />
          <meshBasicMaterial color="#a78bfa" transparent opacity={0.72} side={THREE.DoubleSide} />
        </mesh>
      )}
    </group>
  )
}
