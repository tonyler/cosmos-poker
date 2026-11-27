import { Component, lazy, Suspense, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { parseFen } from '../../lib/fen.js'
import { T } from '../../lib/tokens.js'
import type { ChessClientView, MoveUCI } from '../../types/chess.js'

const Board3D = lazy(() => import('./Board3D.js').then(module => ({ default: module.Board3D })))

// Filled Unicode chess symbols — consistent rendering across platforms
const SYMBOLS: Record<string, string> = {
  king: '♚', queen: '♛', rook: '♜', bishop: '♝', knight: '♞', pawn: '♟',
}
const PROMOTIONS: Record<string, string> = { q: '♛ Queen', r: '♜ Rook', b: '♝ Bishop', n: '♞ Knight' }

class BoardFallback extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

/** SVG-rendered piece — consistent look across all browsers and OS */
function Piece({ type, color }: { type: string; color: 'white' | 'black' }) {
  const isWhite = color === 'white'
  return (
    <svg viewBox="0 0 48 48" width="78%" height="78%" aria-hidden style={{ display: 'block', pointerEvents: 'none' }}>
      <text
        x="24" y="38"
        textAnchor="middle"
        fontSize="37"
        fill={isWhite ? '#dde6ff' : '#12102c'}
        stroke={isWhite ? '#5566aa' : '#a78bfa'}
        strokeWidth={isWhite ? '1.6' : '1.0'}
        paintOrder="stroke fill"
        fontFamily='"Segoe UI Symbol", "Apple Symbols", "Noto Sans Symbols2", serif'
      >
        {SYMBOLS[type]}
      </text>
    </svg>
  )
}

// Board palette — midnight indigo theme
const SQ: Record<string, Record<string, string>> = {
  light: { none: '#9aabc0', selected: '#5b21b6', lastMove: '#3d4a80', check: '#7f1d1d' },
  dark:  { none: '#1c2240', selected: '#4c1d95', lastMove: '#252d60', check: '#6b1818' },
}

function sqBg(isLight: boolean, selected: boolean, lastMove: boolean, check: boolean): string {
  const key = isLight ? 'light' : 'dark'
  if (check)    return SQ[key].check
  if (selected) return SQ[key].selected
  if (lastMove) return SQ[key].lastMove
  return SQ[key].none
}

export function ChessBoard({ view, flat, onMove, disabled }: {
  view: ChessClientView
  flat: boolean
  onMove: (move: MoveUCI) => void
  disabled: boolean
}) {
  const [sel, setSel] = useState<string | null>(null)
  const [promotions, setPromotions] = useState<string[]>([])
  const pieces = useMemo(
    () => new Map(parseFen(view.fen).map(p => [p.square, p])),
    [view.fen],
  )

  useEffect(() => { setSel(null); setPromotions([]) }, [view.fen, view.status, disabled])

  const choose = (move: string) => { setSel(null); setPromotions([]); onMove(move) }

  const onSquareClick = (sq: string) => {
    if (disabled || view.turn !== view.myColor || view.status !== 'playing') return
    const candidates = sel ? view.legalMoves.filter(m => m.startsWith(sel + sq)) : []
    if (candidates.length > 1) setPromotions(candidates)
    else if (candidates.length === 1) choose(candidates[0])
    else setSel(view.legalMoves.some(m => m.startsWith(sq)) ? sq : null)
  }

  const files = view.myColor === 'white' ? 'abcdefgh' : 'hgfedcba'
  const ranks = view.myColor === 'white' ? '87654321' : '12345678'

  const flatBoard = (
    <div style={{
      height: '100%',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      containerType: 'size',
      background: T.base,
      padding: '10px',
    }}>
      {/* Board frame */}
      <div style={{
        width: 'min(96cqw, 96cqh, 560px)',
        aspectRatio: '1 / 1',
        background: '#070819',
        borderRadius: 10,
        padding: 'clamp(6px, 2cqmin, 20px)',
        boxShadow: '0 24px 64px rgba(0,0,0,0.70), 0 0 0 1px rgba(167,139,250,0.20), inset 0 1px 0 rgba(167,139,250,0.14)',
        display: 'flex',
        flexDirection: 'column',
      }}>
        {/* 8×8 grid */}
        <div
          role="group"
          aria-label="Chess board"
          style={{
            flex: 1,
            display: 'grid',
            gridTemplateColumns: 'repeat(8, 1fr)',
            gridTemplateRows: 'repeat(8, 1fr)',
            borderRadius: 4,
            overflow: 'hidden',
          }}
        >
          {Array.from(ranks).flatMap((rank, row) =>
            Array.from(files, (file, col) => {
              const sq = file + rank
              const piece = pieces.get(sq)
              const isLight = (col + row) % 2 === 0
              const isSelected = sel === sq
              const isTarget = !!sel && view.legalMoves.some(m => m.startsWith(sel + sq))
              const isLastMove = !!(view.lastMove && (view.lastMove.slice(0, 2) === sq || view.lastMove.slice(2, 4) === sq))
              const isCheck = view.inCheck && piece?.type === 'king' && piece.color === view.turn
              // Show file label bottom-left of bottom row, rank label top-right of right col
              const showFile = row === 7
              const showRank = col === 7

              return (
                <button
                  key={sq}
                  type="button"
                  disabled={disabled}
                  aria-pressed={isSelected}
                  aria-label={piece ? `${sq} ${piece.color} ${piece.type}` : sq}
                  onClick={() => onSquareClick(sq)}
                  style={{
                    border: 0, padding: 0, minWidth: 0, minHeight: 0,
                    position: 'relative',
                    background: sqBg(isLight, isSelected, isLastMove, isCheck),
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: disabled ? 'default' : 'pointer',
                    outline: 'none',
                    transition: 'background 0.12s',
                  }}
                >
                  {/* Coordinate labels */}
                  {showFile && (
                    <span style={{
                      position: 'absolute', bottom: 2, left: 3,
                      fontSize: 'clamp(7px, 1.1cqmin, 11px)',
                      fontFamily: T.sans, fontWeight: 700, lineHeight: 1,
                      color: isLight ? '#5060a0' : '#6878b8',
                      pointerEvents: 'none',
                    }}>{file}</span>
                  )}
                  {showRank && (
                    <span style={{
                      position: 'absolute', top: 2, right: 3,
                      fontSize: 'clamp(7px, 1.1cqmin, 11px)',
                      fontFamily: T.sans, fontWeight: 700, lineHeight: 1,
                      color: isLight ? '#5060a0' : '#6878b8',
                      pointerEvents: 'none',
                    }}>{rank}</span>
                  )}

                  {/* Legal-move dot (empty target) */}
                  {isTarget && !piece && (
                    <div style={{
                      width: '30%', height: '30%',
                      borderRadius: '50%',
                      background: isLight ? 'rgba(30, 20, 80, 0.50)' : 'rgba(167, 139, 250, 0.72)',
                      pointerEvents: 'none',
                    }} />
                  )}

                  {/* Legal-move ring (capture target) */}
                  {isTarget && piece && (
                    <div style={{
                      position: 'absolute', inset: '3px',
                      borderRadius: '50%',
                      border: `3px solid ${isLight ? 'rgba(30, 20, 80, 0.55)' : 'rgba(167, 139, 250, 0.80)'}`,
                      pointerEvents: 'none',
                    }} />
                  )}

                  {/* Piece */}
                  {piece && <Piece type={piece.type} color={piece.color} />}
                </button>
              )
            })
          )}
        </div>
      </div>
    </div>
  )

  return (
    <>
      {flat ? flatBoard : (
        <BoardFallback fallback={flatBoard}>
          <Suspense fallback={flatBoard}>
            <Board3D view={view} selectedSquare={sel} onSquareClick={onSquareClick} fallback={flatBoard} />
          </Suspense>
        </BoardFallback>
      )}

      {/* Promotion picker */}
      {promotions.length > 0 && (
        <div
          role="group"
          aria-label="Choose promotion piece"
          style={{
            position: 'absolute', inset: 'auto 0 0',
            padding: '12px 16px',
            background: T.modalBg,
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            borderTop: `1px solid ${T.borderStrong}`,
            display: 'flex', gap: 8,
          }}
        >
          {promotions.map(move => (
            <button key={move} type="button" onClick={() => choose(move)} style={{
              flex: 1, minHeight: 52, borderRadius: 12,
              border: `1px solid ${T.borderStrong}`,
              background: T.bgPurple,
              color: T.textPrimary,
              fontFamily: T.sans, fontSize: 14, fontWeight: 700,
              cursor: 'pointer',
            }}>
              {PROMOTIONS[move[4]]}
            </button>
          ))}
          <button type="button" onClick={() => setPromotions([])} style={{
            minHeight: 52, borderRadius: 12, padding: '0 14px',
            border: `1px solid ${T.border}`,
            background: T.rowBg,
            color: T.textMuted,
            fontFamily: T.sans, fontSize: 14, fontWeight: 700,
            cursor: 'pointer',
          }}>
            ✕
          </button>
        </div>
      )}
    </>
  )
}
