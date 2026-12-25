// The chess table from your own chair. It fills the screen behind the plates and
// action rows, and frames the board inside the space they leave free.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useReducedMotion } from 'framer-motion'
import { parseFen } from '../../lib/fen.js'
import { useBoardInput } from './useBoardInput.js'
import { PromotionSheet } from './PromotionSheet.js'
import type { createChessScene } from './three/scene.js'
import type { ChessClientView, MoveUCI } from '../../types/chess.js'

interface Props {
  view: ChessClientView
  onMove: (move: MoveUCI) => void
  disabled: boolean
  opponentId: string
  /** The free space between the plates. */
  area: RefObject<HTMLElement>
  onFail: () => void
}

export function ChessTable3D({ view, onMove, disabled, opponentId, area, onFail }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const scene = useRef<ReturnType<typeof createChessScene> | null>(null)
  const still = useReducedMotion() ?? false
  const [ready, setReady] = useState(0)
  const [cursor, setCursor] = useState<string | null>(null)
  const { sel, targets, promotions, press, choose, cancel } = useBoardInput(view, onMove, disabled)
  const fail = useRef(onFail)
  fail.current = onFail

  useEffect(() => {
    let cancelled = false
    void import('./three/scene.js').then(({ createChessScene }) => {
      if (cancelled || !host.current) return
      scene.current = createChessScene(host.current, { still, onLost: () => fail.current() })
      setReady((n) => n + 1)
    }).catch(() => fail.current())
    return () => {
      cancelled = true
      scene.current?.dispose()
      scene.current = null
    }
  }, [still])

  useLayoutEffect(() => {
    const stage = host.current
    const box = area.current
    if (!ready || !stage || !box) return
    const measure = () => {
      const outer = stage.getBoundingClientRect()
      const inner = box.getBoundingClientRect()
      scene.current?.resize({
        width: outer.width,
        height: outer.height,
        area: { left: inner.left - outer.left, top: inner.top - outer.top, width: inner.width, height: inner.height },
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    observer.observe(box)
    return () => observer.disconnect()
  }, [ready, area])

  useEffect(() => {
    if (!ready) return
    scene.current?.update({
      fen: view.fen, lastMove: view.lastMove, myColor: view.myColor, turn: view.turn, inCheck: view.inCheck,
      result: view.result, selected: sel, targets, cursor, opponentId,
    })
    // `targets` follows from the selection and the legal moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, view.fen, view.lastMove, view.myColor, view.turn, view.inCheck, view.result, sel, cursor, opponentId])

  const tap = (event: React.MouseEvent) => {
    const box = host.current!.getBoundingClientRect()
    const hit = scene.current?.pick(event.clientX - box.left, event.clientY - box.top)
    if (!hit) return
    // A tall enemy piece that cannot be taken must not hide the square behind it.
    const mine = hit.piece && view.legalMoves.some((m) => m.startsWith(hit.piece!))
    const behind = sel && hit.floor && targets.includes(hit.floor) && !mine && !targets.includes(hit.piece ?? '')
    const square = behind ? hit.floor : hit.piece ?? hit.floor
    if (square) press(square)
  }

  const pieces = new Map(parseFen(view.fen).map((p) => [p.square, p]))
  const files = view.myColor === 'white' ? 'abcdefgh' : 'hgfedcba'
  const ranks = view.myColor === 'white' ? '87654321' : '12345678'

  return (
    <>
      <div ref={host} className="cb3" data-testid="chess-3d" data-mine={(!disabled && view.status === 'playing' && view.turn === view.myColor) || undefined} onClick={tap} />
      {/* The same squares for keyboards and screen readers. */}
      <div className="t3-sr" role="group" aria-label="Chess board">
        {Array.from(ranks).flatMap((rank) => Array.from(files, (file) => {
          const sq = file + rank
          const piece = pieces.get(sq)
          return (
            <button key={sq} type="button" disabled={disabled} aria-pressed={sel === sq} onClick={() => press(sq)} onFocus={() => setCursor(sq)} onBlur={() => setCursor(null)}>
              {piece ? `${sq} ${piece.color} ${piece.type}` : sq}
            </button>
          )
        }))}
      </div>
      <PromotionSheet moves={promotions} color={view.myColor} onChoose={choose} onBack={cancel} />
    </>
  )
}
