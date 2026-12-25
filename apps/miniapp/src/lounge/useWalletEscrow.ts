import { useEffect, useState } from 'react'
import { api, type ChainConfig } from '../lib/api.js'

/** Paid tables stay closed until the server says custodial transfers are on. */
export function useWalletEscrow(): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let active = true
    new Promise<ChainConfig & { walletEscrowEnabled?: boolean }>((resolve) => resolve(api.config()))
      .then((config) => { if (active) setOpen(config?.walletEscrowEnabled === true) })
      .catch(() => {})
    return () => { active = false }
  }, [])
  return open
}
