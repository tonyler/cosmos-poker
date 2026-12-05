import { useState } from 'react'
import { T } from '../../lib/tokens.js'
import { formatAtom } from '../../lib/atoms.js'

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

  return (
    <div style={{
      position: 'absolute', inset: 0, zIndex: 100,
      background: T.modalBg,
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      padding: 20,
    }}>
      <div style={{
        background: T.surface,
        border: `1px solid ${T.borderStrong}`,
        borderRadius: 16,
        padding: '20px 24px',
        maxWidth: 340,
        width: '100%',
      }}>
        <h3 style={{
          margin: '0 0 12px', fontFamily: T.sans, fontSize: 16, fontWeight: 700,
          color: T.textPrimary, textAlign: 'center',
        }}>
          {isProposer ? 'Waiting for votes…' : `${name(vote.proposerId)} wants to end the game`}
        </h3>

        <p style={{
          margin: '0 0 16px', fontFamily: T.sans, fontSize: 13,
          color: T.textSecondary, textAlign: 'center',
        }}>
          Split the pot by chip stacks
        </p>

        {/* Payout preview table */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 20 }}>
          {sorted.map(p => (
            <div key={p.userId} style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              padding: '6px 10px',
              background: p.userId === myUserId ? 'rgba(240, 200, 32, 0.08)' : 'transparent',
              borderRadius: 8,
              fontFamily: T.sans, fontSize: 13,
            }}>
              <span style={{ color: p.userId === myUserId ? T.textGold : T.textPrimary, fontWeight: p.userId === myUserId ? 600 : 400 }}>
                {name(p.userId)} {p.userId === myUserId && '(you)'}
              </span>
              <span style={{ color: T.textGold, fontWeight: 600 }}>
                {formatAtom(p.payoutUatom)} ATOM
              </span>
            </div>
          ))}
        </div>

        {isProposer ? (
          <button
            onClick={() => handleRespond(false)}
            disabled={responded}
            style={{
              width: '100%', padding: '10px 0', borderRadius: 10,
              background: `linear-gradient(180deg, #c43d38 0%, ${T.red} 100%)`,
              border: `1px solid ${T.redEdge}`,
              color: '#fff', fontFamily: T.sans, fontSize: 14, fontWeight: 600,
              cursor: responded ? 'not-allowed' : 'pointer',
              opacity: responded ? 0.6 : 1,
            }}
          >
            Cancel
          </button>
        ) : (
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              onClick={() => handleRespond(false)}
              disabled={responded}
              style={{
                flex: 1, padding: '10px 0', borderRadius: 10,
                background: `linear-gradient(180deg, #c43d38 0%, ${T.red} 100%)`,
                border: `1px solid ${T.redEdge}`,
                color: '#fff', fontFamily: T.sans, fontSize: 14, fontWeight: 600,
                cursor: responded ? 'not-allowed' : 'pointer',
                opacity: responded ? 0.6 : 1,
              }}
            >
              Decline
            </button>
            <button
              onClick={() => handleRespond(true)}
              disabled={responded}
              style={{
                flex: 1, padding: '10px 0', borderRadius: 10,
                background: `linear-gradient(180deg, #2ab060 0%, ${T.green} 100%)`,
                border: `1px solid ${T.greenEdge}`,
                color: '#fff', fontFamily: T.sans, fontSize: 14, fontWeight: 600,
                cursor: responded ? 'not-allowed' : 'pointer',
                opacity: responded ? 0.6 : 1,
              }}
            >
              Accept
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
