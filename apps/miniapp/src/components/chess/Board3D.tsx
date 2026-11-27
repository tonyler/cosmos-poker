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
  const { camera, size } = useThree()
  useEffect(() => {
    camera.position.set(4, 11, 13.5)
    camera.lookAt(4, 0, 4)
    camera.zoom = Math.min(size.width, size.height) / 10
    camera.updateProjectionMatrix()
  }, [camera, size.width, size.height])
  return null
}

function BoardScene({ view, selectedSquare, onSquareClick }: BoardSceneProps) {
  const pieces = useMemo(() => parseFen(view.fen), [view.fen])
  const myColor = view.myColor

  const [lastFrom, lastTo] = useMemo(() => {
    if (!view.lastMove) return [null, null]
    return uciSquares(view.lastMove)
  }, [view.lastMove])

  // Legal moves from selected square
  const legalTargets = useMemo(() => {
    if (!selectedSquare) return new Set<string>()
    return new Set(
      view.legalMoves
        .filter((m) => m.startsWith(selectedSquare))
        .map((m) => m.slice(2, 4)),
    )
  }, [selectedSquare, view.legalMoves])

  // King square when in check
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

      {/* Warm overhead light */}
      <ambientLight intensity={0.5} />
      <directionalLight
        position={[6, 12, 8]}
        intensity={1.4}
        color="#ffe8c0"
        castShadow
      />
      <directionalLight position={[-4, 6, -4]} intensity={0.3} color="#c0d0ff" />

      {/* Board border frame */}
      <mesh position={[4, -0.02, 4]} receiveShadow>
        <boxGeometry args={[9, 0.14, 9]} />
        <meshStandardMaterial color="#2c1a0e" roughness={0.95} metalness={0.0} />
      </mesh>

      {/* Squares */}
      {squares.map(({ sq, x, z, isLight }) => (
        <Square3D
          key={sq}
          position={[x, 0, z]}
          isLight={isLight}
          highlight={squareHighlight(sq)}
          onClick={() => onSquareClick(sq)}
        />
      ))}

      {/* Pieces */}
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
      style={{ width: '100%', height: '100%', background: '#1a1206' }}
      orthographic
      camera={{ near: 0.1, far: 100 }}
    >
      <BoardScene {...props} />
    </Canvas>
  )
}
