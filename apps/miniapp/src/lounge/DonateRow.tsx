import { useState } from 'react'
import { useStore } from '../store/index.js'
import { Row, Tile } from './ui.js'

/** The owner's donation address. It is never a game address: buy-ins only go
 * where a wallet ticket from the server says. */
export const DONATION_ADDRESS = 'cosmos1exyxrpp3afkf4a2n5xp3ert63d46rdmhlsqrya'

export function DonateRow() {
  const showToast = useStore((s) => s.showToast)
  const [copyFailed, setCopyFailed] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(DONATION_ADDRESS)
      setCopyFailed(false)
      showToast('Donation address copied')
    } catch {
      setCopyFailed(true)
      showToast("Couldn't copy")
    }
  }

  return (
    <>
      <Row
        lead={<Tile icon="heart" color="coral" />}
        title="Support MEOW"
        end={<span className="lg-address">{DONATION_ADDRESS.slice(0, 9)}…{DONATION_ADDRESS.slice(-4)}</span>}
        onClick={() => void copy()}
      />
      {/* No clipboard here: show the whole address to select by hand. */}
      {copyFailed && <p className="lg-status lg-address--full">{DONATION_ADDRESS}</p>}
    </>
  )
}
