// The hand log: one sheet of lines, closed by its own full-width row.
import { useEffect, useRef } from 'react'
import './table3d.css'

interface GameLogProps {
  entries: string[]
  onClose: () => void
}

export function GameLog({ entries, onClose }: GameLogProps) {
  const bottomRef = useRef<HTMLLIElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [entries.length])

  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [onClose])

  return (
    <div onClick={onClose} style={{ position: 'absolute', inset: 0, zIndex: 35, background: 'rgba(13, 10, 19, 0.55)' }}>
      <section className="t3-sheet" aria-label="Hand log" onClick={(event) => event.stopPropagation()}>
        <ol className="t3-sheet-list">
          {entries.length === 0 ? (
            <li className="t3-entry">No actions yet</li>
          ) : entries.map((entry, i) => entry.startsWith('──')
            ? <li key={i} className="t3-street">{entry.replace(/^─+\s*/, '').replace(/\s*─+$/, '')}</li>
            : <li key={i} className="t3-entry">{entry}</li>)}
          <li ref={bottomRef} aria-hidden />
        </ol>
        <div className="t3-rows">
          <button type="button" className="t3-row" onClick={onClose}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M15 5l-7 7 7 7" />
            </svg>
            <span>Back</span>
          </button>
        </div>
      </section>
    </div>
  )
}
