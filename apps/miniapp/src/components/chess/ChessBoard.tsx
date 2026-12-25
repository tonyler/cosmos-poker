import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import '../table/table3d.css'
import './chess.css'
import { Piece } from './Piece.js'
import { parseFen } from '../../lib/fen.js'
import { useBoardInput } from './useBoardInput.js'
import { PromotionSheet } from './PromotionSheet.js'
import type { ChessClientView, MoveUCI } from '../../types/chess.js'

export function ChessBoard({ view, onMove, disabled }: {
  view: ChessClientView
  onMove: (move: MoveUCI) => void
  disabled: boolean
}) {
  const { sel, targets, promotions, press, choose, cancel } = useBoardInput(view, onMove, disabled)
  const pieces = useMemo(
    () => new Map(parseFen(view.fen).map(p => [p.square, p])),
    [view.fen],
  )

  // A capture is one piece fewer than a moment ago: burst where it happened.
  const [burst, setBurst] = useState<{ square: string; id: number } | null>(null)
  const count = useRef(pieces.size)
  useEffect(() => {
    if (pieces.size < count.current && view.lastMove) setBurst({ square: view.lastMove.slice(2, 4), id: Date.now() })
    else setBurst(null)
    count.current = pieces.size
    // Only a new position can be a capture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.fen])

  const files = view.myColor === 'white' ? 'abcdefgh' : 'hgfedcba'
  const ranks = view.myColor === 'white' ? '87654321' : '12345678'

  const myTurn = !disabled && view.status === 'playing' && view.turn === view.myColor
  const from = view.lastMove?.slice(0, 2)
  const to = view.lastMove?.slice(2, 4)
  /** How far, in squares, the last piece travelled to get where it is. */
  const travel = from && to
    ? {
        '--dx': `${(files.indexOf(from[0]!) - files.indexOf(to[0]!)) * 109}%`,
        '--dy': `${(ranks.indexOf(from[1]!) - ranks.indexOf(to[1]!)) * 109}%`,
      } as CSSProperties
    : undefined

  return (
    <>
      <div className="cb">
        <div className="cb-frame" data-mine={myTurn || undefined}>
          <div className="cb-grid" role="group" aria-label="Chess board">
            {Array.from(ranks).flatMap((rank, row) =>
              Array.from(files, (file, col) => {
                const sq = file + rank
                const piece = pieces.get(sq)
                const isTarget = targets.includes(sq)
                const arrived = sq === to && !!piece

                return (
                  <button
                    key={sq}
                    type="button"
                    className="cb-square"
                    disabled={disabled}
                    aria-pressed={sel === sq}
                    aria-label={piece ? `${sq} ${piece.color} ${piece.type}` : sq}
                    onClick={() => press(sq)}
                    data-light={(col + row) % 2 === 0 || undefined}
                    data-selected={sel === sq || undefined}
                    data-last={sq === from || sq === to || undefined}
                    data-check={(view.inCheck && piece?.type === 'king' && piece.color === view.turn) || undefined}
                    data-arrived={arrived || undefined}
                    style={arrived ? travel : undefined}
                  >
                    {row === 7 && <span className="cb-coord cb-file">{file}</span>}
                    {col === 7 && <span className="cb-coord cb-rank">{rank}</span>}
                    {isTarget && (piece ? <span className="cb-target" /> : <span className="cb-dot" />)}
                    {/* A new key per move replays the slide. */}
                    {piece && <span key={arrived ? view.lastMove : piece.type + piece.color} className="cb-piece"><Piece type={piece.type} color={piece.color} /></span>}
                    {burst?.square === sq && (
                      <span key={burst.id} className="cb-burst" aria-hidden>
                        {Array.from({ length: 8 }, (_, i) => <i key={i} style={{ '--turn': `${i * 45 + 20}deg` } as CSSProperties} />)}
                      </span>
                    )}
                  </button>
                )
              })
            )}
          </div>
        </div>
      </div>

      <PromotionSheet moves={promotions} color={view.myColor} onChoose={choose} onBack={cancel} />
    </>
  )
}
