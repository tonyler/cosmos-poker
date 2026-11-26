import type { Deposit, Logger, TxData } from './types.js'

const MSG_SEND = '/cosmos.bank.v1beta1.MsgSend'
const MSG_MULTI_SEND = '/cosmos.bank.v1beta1.MsgMultiSend'
const UATOM = 'uatom'

/**
 * Extract deposits of the configured denom destined for `depositAddress` from a single tx.
 *
 * Rules:
 *   - tx.code !== 0  → skip entirely (failed tx)
 *   - Wrong denom coins → log and ignore
 *   - Sends to other addresses → ignore
 *   - subIndex distinguishes multiple outputs in one MsgMultiSend
 */
export function extractDeposits(
  tx: TxData,
  depositAddress: string,
  log?: Logger,
  denom = UATOM,
): Deposit[] {
  if (tx.code !== 0) return []

  const deposits: Deposit[] = []

  for (let msgIndex = 0; msgIndex < tx.messages.length; msgIndex++) {
    const msg = tx.messages[msgIndex]

    if (msg.typeUrl === MSG_SEND) {
      if (msg.toAddress !== depositAddress) continue

      let sub = 0
      for (const coin of msg.amount ?? []) {
        if (coin.denom !== denom) {
          log?.warn({ txhash: tx.hash, denom: coin.denom }, `Ignoring non-${denom} denom in MsgSend`)
          continue
        }
        deposits.push({
          txhash: tx.hash,
          msgIndex,
          subIndex: sub++,
          fromAddress: msg.fromAddress ?? '',
          amount: BigInt(coin.amount),
          memo: tx.memo,
        })
      }
    } else if (msg.typeUrl === MSG_MULTI_SEND) {
      for (let outIdx = 0; outIdx < (msg.outputs ?? []).length; outIdx++) {
        const output = msg.outputs![outIdx]
        if (output.address !== depositAddress) continue

        for (const coin of output.coins) {
          if (coin.denom !== denom) {
            log?.warn(
              { txhash: tx.hash, denom: coin.denom },
              `Ignoring non-${denom} denom in MsgMultiSend output`,
            )
            continue
          }
          deposits.push({
            txhash: tx.hash,
            msgIndex,
            subIndex: outIdx,
            fromAddress: msg.inputs?.[0]?.address ?? '',
            amount: BigInt(coin.amount),
            memo: tx.memo,
          })
        }
      }
    }
  }

  return deposits
}

/**
 * What the chain's transfer events say reached `depositAddress` in `denom`,
 * minus what the decoded messages already account for. Above zero means money
 * arrived in a way the decoder can't read (IBC, authz, a module), so the
 * watcher keeps it as unmatched instead of losing it. Zero when the tx failed
 * or carries no events.
 */
export function unreadAmount(
  tx: TxData,
  depositAddress: string,
  decoded: Deposit[],
  denom = UATOM,
): bigint {
  if (tx.code !== 0 || !tx.transfers) return 0n
  let received = 0n
  for (const t of tx.transfers) {
    if (t.recipient !== depositAddress) continue
    for (const part of t.amount.split(',')) {
      const m = /^(\d+)(.+)$/.exec(part.trim())
      if (m && m[2] === denom) received += BigInt(m[1])
    }
  }
  const credited = decoded.reduce((sum, d) => sum + d.amount, 0n)
  return received > credited ? received - credited : 0n
}

/** Who sent the first transfer to `depositAddress` in this tx, if the events say. */
export function firstSender(tx: TxData, depositAddress: string): string {
  return tx.transfers?.find((t) => t.recipient === depositAddress)?.sender ?? ''
}

/** Build the idempotency key for a deposit — shared by watcher and resolveUnmatched. */
export function depositIdempotencyKey(
  txhash: string,
  msgIndex: number,
  subIndex: number,
): string {
  return `deposit:${txhash}:${msgIndex}:${subIndex}`
}
