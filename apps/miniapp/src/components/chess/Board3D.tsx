import { useCallback, useEffect, useMemo } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import { Square3D } from './Square3D.js'
import { Piece3D } from './Piece3D.js'
import { parseFen, uciSquares } from '../../lib/fen.js'
import type { ChessClientView } from '../../types/chess.js'

interface BoardSceneProps {
  view: ChessClientView
  selectedSquare: string | null
  onSquareClick: (square: string) => void
}

function CameraSetup() {
  const { camera } = useThree()
  useEffect(() => {
    camera.position.set(4, 9, 12)
    camera.lookAt(4, 0, 4)
    camera.updateProjectionMatrix()
  }, [camera])
  return null
}

function BoardScene({ view, selectedSquare, onSquareClick }: BoardSceneProps) {
  const pieces = useMemo(() => parseFen(view.fen), [view.fen])
  const myColor = view.myColor

  const [lastFrom, lastTo] = useMemo(() => {
    if (!view.lastMove) return [null, null]
    return uciSquares(view.lastMove)
  }, [view.lastMove])

  const legalTargets = useMemo(() => {
    if (!selectedSquare) return new Set<string>()
    return new Set(
      view.legalMoves
        .filter((m) => m.startsWith(selectedSquare))
        .map((m) => m.slice(2, 4)),
    )
  }, [selectedSquare, view.legalMoves])

  const checkSquare = useMemo(() => {
    if (!view.inCheck) return null
    const king = pieces.find((p) => p.type === 'king' && p.color === view.turn)
    return king?.square ?? null
  }, [view.inCheck, view.turn, pieces])

  const squareHighlight = useCallback((sq: string) => {
    if (sq === checkSquare) return 'check' as const
    if (sq === selectedSquare) return 'selected' as const
    if (legalTargets.has(sq)) return 'legal-move' as const
    if (sq === lastFrom || sq === lastTo) return 'last-move' as const
    return 'none' as const
  }, [checkSquare, selectedSquare, legalTargets, lastFrom, lastTo])

  const files = 'abcdefgh'
  const squares = useMemo(() => {
    const result: Array<{ sq: string; x: number; z: number; isLight: boolean }> = []
    for (let ri = 0; ri < 8; ri++) {
      for (let fi = 0; fi < 8; fi++) {
        const rank = myColor === 'white' ? 8 - ri : ri + 1
        const fileIdx = myColor === 'white' ? fi : 7 - fi
        const sq = files[fileIdx] + rank
        const isLight = (fi + ri) % 2 === 0
        result.push({ sq, x: fi + 0.5, z: ri + 0.5, isLight })
      }
    }
    return result
  }, [myColor])

  return (
    <>
      <CameraSetup />
      <fog attach="fog" args={['#060812', 22, 60]} />

      {/* Cool blue ambient — lifts shadows without washing out */}
      <ambientLight intensity={0.22} color="#8090cc" />

      {/* Main key light — crisp white from front-above, casts shadows */}
      <directionalLight
        position={[5, 14, 9]}
        intensity={2.2}
        color="#ffffff"
        castShadow
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
        shadow-camera-near={0.5}
        shadow-camera-far={40}
        shadow-camera-left={-8}
        shadow-camera-right={8}
        shadow-camera-top={8}
        shadow-camera-bottom={-8}
        shadow-bias={-0.0005}
      />

      {/* Violet rim light from behind — dramatic silhouette on pieces */}
      <directionalLight position={[-5, 5, -7]} intensity={0.7} color="#6040ff" />

      {/* Purple point glow hovering above the board centre */}
      <pointLight position={[4, 5, 4]} intensity={1.2} color="#a78bfa" distance={14} decay={2} />

      {/* Cool blue fill from the front */}
      <directionalLight position={[0, 3, 14]} intensity={0.35} color="#c0d4ff" />

      {/* Board border frame — dark metallic */}
      <mesh position={[4, -0.02, 4]} receiveShadow>
        <boxGeometry args={[9, 0.14, 9]} />
        <meshPhysicalMaterial color="#0a0b1e" roughness={0.25} metalness={0.65} />
      </mesh>

      {/* Reflective ground plane under the board */}
      <mesh position={[4, -0.1, 4]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[22, 22]} />
        <meshPhysicalMaterial color="#06070f" roughness={0.06} metalness={0.92} />
      </mesh>

      {squares.map(({ sq, x, z, isLight }) => (
        <Square3D
          key={sq}
          position={[x, 0, z]}
          isLight={isLight}
          highlight={squareHighlight(sq)}
          onClick={() => onSquareClick(sq)}
        />
      ))}

      {pieces.map((piece) => {
        const isSelected = piece.square === selectedSquare
        const inCheck = piece.type === 'king' && piece.square === checkSquare
        return (
          <Piece3D
            key={`${piece.square}-${piece.type}-${piece.color}`}
            piece={piece}
            myColor={myColor}
            isSelected={isSelected}
            inCheck={inCheck}
            isCapturing={false}
            onClick={() => onSquareClick(piece.square)}
          />
        )
      })}
    </>
  )
}

export function Board3D({ fallback, ...props }: BoardSceneProps & { fallback: React.ReactNode }) {
  return (
    <Canvas
      shadows
      fallback={fallback}
      dpr={[1, 1.5]}
      style={{ width: '100%', height: '100%', background: '#060812' }}
      camera={{ position: [4, 9, 12], fov: 42, near: 0.1, far: 120 }}
    >
      <BoardScene {...props} />
    </Canvas>
  )
}
