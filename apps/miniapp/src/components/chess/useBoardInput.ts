// Picking a piece and a square. The flat board and the 3D table share it.
import { useEffect, useState } from 'react'
import type { ChessClientView, MoveUCI } from '../../types/chess.js'

export function useBoardInput(view: ChessClientView, onMove: (move: MoveUCI) => void, disabled: boolean) {
  const [sel, setSel] = useState<string | null>(null)
  const [promotions, setPromotions] = useState<string[]>([])

  useEffect(() => { setSel(null); setPromotions([]) }, [view.fen, view.status, disabled])

  const choose = (move: string) => { setSel(null); setPromotions([]); onMove(move) }

  const press = (sq: string) => {
    if (disabled || view.turn !== view.myColor || view.status !== 'playing') return
    const candidates = sel ? view.legalMoves.filter((m) => m.startsWith(sel + sq)) : []
    if (candidates.length > 1) setPromotions(candidates)
    else if (candidates.length === 1) choose(candidates[0]!)
    else setSel(view.legalMoves.some((m) => m.startsWith(sq)) ? sq : null)
  }

  const targets = sel ? [...new Set(view.legalMoves.filter((m) => m.startsWith(sel)).map((m) => m.slice(2, 4)))] : []

  return { sel, targets, promotions, press, choose, cancel: () => setPromotions([]) }
}
