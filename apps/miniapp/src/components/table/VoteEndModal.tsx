import { useState } from 'react'
import { formatAtom } from '../../lib/atoms.js'
import { getCoinDenom } from '../../lib/network.js'
import './table3d.css'

interface VoteEndModalProps {
  vote: {
    proposerId: string
    payoutPreview: { userId: string; chips: number; payoutUatom: string }[]
  }
  myUserId: string
  nameMap: Record<string, string>
  onRespond: (accept: boolean) => void
}

export function VoteEndModal({ vote, myUserId, nameMap, onRespond }: VoteEndModalProps) {
  const name = (uid: string) => nameMap[uid] ?? uid.slice(0, 8)
  const isProposer = vote.proposerId === myUserId
  const [responded, setResponded] = useState(false)

  const handleRespond = (accept: boolean) => {
    if (responded) return // ponytail: prevent double-click, server is idempotent anyway
    setResponded(true)
    onRespond(accept)
  }

  // ponytail: toSorted to avoid mutating store state
  const sorted = [...vote.payoutPreview].sort((a, b) => b.chips - a.chips)

  const row = (accept: boolean, tone: string, label: string, path: string) => (
    <button type="button" className={`t3-row ${tone}`} disabled={responded} onClick={() => handleRespond(accept)}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={path} />
      </svg>
      <span>{label}</span>
    </button>
  )
  const cross = 'M6 6l12 12M18 6 6 18'

  return (
    <section className="t3-sheet" aria-labelledby="vote-title" style={{ zIndex: 60 }}>
      <h2 className="t3-sheet-title" id="vote-title">
        {isProposer ? 'Waiting for votes…' : `${name(vote.proposerId)} wants to end`}
      </h2>
      <ul className="t3-sheet-list">
        {sorted.map((p) => (
          <li key={p.userId} className="t3-payout" data-me={p.userId === myUserId}>
            <span>{p.userId === myUserId ? 'You' : name(p.userId)}</span>
            <span>{formatAtom(p.payoutUatom)} {getCoinDenom()}</span>
          </li>
        ))}
      </ul>
      <div className="t3-rows">
        {isProposer ? row(false, 't3-fold', 'Cancel', cross) : (
          <>
            {row(true, 't3-check', 'Accept', 'M4 12.5 9.5 18 20 6.5')}
            {row(false, 't3-fold', 'Decline', cross)}
          </>
        )}
      </div>
    </section>
  )
}
