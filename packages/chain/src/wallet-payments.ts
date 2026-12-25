import type { Pool } from 'pg'
import { decodeTxRaw } from '@cosmjs/proto-signing'
import { MsgSend } from 'cosmjs-types/cosmos/bank/v1beta1/tx.js'
import { txHashFromBytes, type SigningAdapter } from './signing.js'
import { validAccount, type WalletPolicy } from './wallet.js'

export interface WalletTotals {
  received: bigint
  held: bigint
  review: bigint
  owed: bigint
  paid: bigint
}

export function balanced(t: WalletTotals, balance: bigint) {
  return t.received === t.held + t.review + t.owed + t.paid && balance === t.received - t.paid
}

/** One SQL snapshot. Review funds remain liabilities, never available for gas.
 * The queue includes signed transactions until finality, including failed attempts. */
export async function walletTotals(pool: Pool): Promise<WalletTotals> {
  const {
    rows: [r],
  } = await pool.query(
    `SELECT
       (SELECT COALESCE(sum(amount),0) FROM wallet_receipts) AS received,
       (SELECT COALESCE(sum(amount),0) FROM wallet_receipts WHERE disposition='review') AS review,
       (SELECT COALESCE(sum(amount),0) FROM wallet_tickets WHERE status='held') AS held,
       COALESCE(sum(p.amount) FILTER (WHERE a.hash IS NULL),0) AS owed,
       COALESCE(sum(p.amount) FILTER (WHERE a.hash IS NOT NULL),0) AS paid
     FROM wallet_payments p LEFT JOIN wallet_attempts a ON a.payment_id=p.id AND a.status='confirmed'`,
  )
  return {
    received: BigInt(r.received),
    review: BigInt(r.review),
    held: BigInt(r.held),
    owed: BigInt(r.owed),
    paid: BigInt(r.paid),
  }
}

export function verifyPayment(
  bytes: Uint8Array,
  p: WalletPolicy,
  to: string,
  amount: bigint,
  seq: bigint,
  timeout: bigint,
) {
  const { body, authInfo } = decodeTxRaw(bytes)
  const msg = body.messages[0],
    fee = authInfo.fee
  if (
    body.messages.length !== 1 ||
    msg.typeUrl !== '/cosmos.bank.v1beta1.MsgSend' ||
    body.timeoutHeight !== timeout ||
    authInfo.signerInfos.length !== 1 ||
    authInfo.signerInfos[0].sequence !== seq ||
    fee?.granter !== p.sponsor ||
    p.address === p.sponsor ||
    fee.payer ||
    fee.gasLimit !== BigInt(p.gas) ||
    fee.amount.length !== 1 ||
    fee.amount[0].amount !== p.gasFee ||
    fee.amount[0].denom !== p.denom
  ) {
    throw new Error('Invalid sponsored transaction')
  }
  const send = MsgSend.decode(msg.value)
  if (
    amount <= 0n ||
    send.fromAddress !== p.address ||
    send.toAddress !== to ||
    !validAccount(to, p.prefix) ||
    [p.address, p.sponsor].includes(to) ||
    send.amount.length !== 1 ||
    send.amount[0].denom !== p.denom ||
    send.amount[0].amount !== String(amount)
  ) {
    throw new Error('Invalid wallet principal')
  }
}

export async function paymentOutcome(
  signer: SigningAdapter,
  hash: string,
  sequence: bigint,
  timeout: bigint,
  head: number,
  confirmations: number,
) {
  const tx = await signer.getTx(hash)
  if (tx) {
    if (
      !Number.isSafeInteger(tx.code) ||
      tx.code < 0 ||
      !tx.height ||
      !Number.isSafeInteger(tx.height) ||
      tx.height < 1
    ) {
      throw new Error('Invalid payment receipt')
    }
    if (tx.height > head - confirmations + 1) return 'waiting'
    return tx.code === 0 ? 'confirmed' : 'failed'
  }
  if (BigInt(head) <= timeout) return 'rebroadcast'
  if (BigInt(head - confirmations + 1) <= timeout) return 'waiting'
  // Only unchanged sequence in committed state AFTER expiry proves non-inclusion.
  const after = await signer.getSequenceAt(Number(timeout) + 1)
  return BigInt(after) === sequence ? 'expired' : 'review'
}

/** Recover BEFORE reconciliation, as an included tx can already reduce the
 * chain balance. Never re-sign an ambiguous attempt or broadcast before commit. */
export async function recoverPayment(
  pool: Pool,
  signer: SigningAdapter,
  p: WalletPolicy,
  head: number,
  beforeReplay: () => Promise<void>,
) {
  const {
    rows: [a],
  } = await pool.query(
    `SELECT a.*,t.sender,p.amount FROM wallet_attempts a JOIN wallet_payments p ON p.id=a.payment_id
     JOIN wallet_tickets t ON t.memo=p.ticket WHERE a.status IN ('signed','review')`,
  )
  if (!a) return true
  const hash = txHashFromBytes(a.signed_tx)
  if (hash !== a.hash) throw new Error('Corrupt signed payment')
  const seq = BigInt(a.sequence),
    timeout = BigInt(a.timeout_height)
  verifyPayment(a.signed_tx, p, a.sender, BigInt(a.amount), seq, timeout)
  const outcome = await paymentOutcome(signer, hash, seq, timeout, head, p.confirmations)
  if (outcome === 'waiting') {
    if (a.status === 'signed') await beforeReplay()
    return false
  }
  if (outcome === 'rebroadcast') {
    if (a.status !== 'signed') throw new Error('Review required before replay')
    await beforeReplay()
    try {
      await signer.broadcastSync(a.signed_tx)
    } catch (e) {
      if (e instanceof Error && /(?:tx already (?:exists in cache|in mempool)|code 19\b)/i.test(e.message)) {
        return false
      }
      if (e instanceof Error && /code 32\b|account sequence mismatch/i.test(e.message)) {
        const landed = await signer.getTx(hash).catch(() => null)
        if (landed) return false
      }
      throw e
    }
    return false
  }
  await pool.query("UPDATE wallet_attempts SET status=$2 WHERE hash=$1 AND status IN ('signed','review')", [
    hash,
    outcome,
  ])
  if (outcome === 'review') throw new Error('Wallet sequence changed, payment needs review')
  return true
}

export async function sendNextPayment(pool: Pool, signer: SigningAdapter, p: WalletPolicy, minHeight?: number) {
  if (signer.fromAddress !== p.address) throw new Error('Wrong escrow signer')
  const {
    rows: [payment],
  } = await pool.query(
    `SELECT p.id,p.amount,t.sender FROM wallet_payments p JOIN wallet_tickets t ON t.memo=p.ticket
     WHERE NOT EXISTS (SELECT 1 FROM wallet_attempts a WHERE a.payment_id=p.id
       AND (a.status IN ('confirmed','signed','review') OR a.created_at>now()-interval '1 minute'))
     ORDER BY p.id LIMIT 1`,
  )
  if (!payment) return
  const {
    rows: [seqRow],
  } = await pool.query<{ max_seq: string | null }>(
    `SELECT max(sequence)::text AS max_seq FROM wallet_attempts WHERE status = 'confirmed'`,
  )
  const maxConfirmedSeq = seqRow?.max_seq != null ? BigInt(seqRow.max_seq) : null
  const data = await signer.getAccountInfo(minHeight)
  if (data.chainId !== p.chainId || !Number.isSafeInteger(data.sequence) || !Number.isSafeInteger(data.height)) {
    throw new Error('Unexpected chain or signer data')
  }
  if (minHeight !== undefined && data.height < minHeight) {
    throw new Error(`RPC temporarily unavailable: signer height ${data.height} behind ${minHeight}`)
  }
  if (maxConfirmedSeq !== null && BigInt(data.sequence) <= maxConfirmedSeq) {
    throw new Error(
      `RPC temporarily unavailable: stale account sequence ${data.sequence} <= last confirmed ${maxConfirmedSeq}`,
    )
  }
  const timeout = BigInt(data.height) + 30n,
    amount = BigInt(payment.amount)
  const bytes = await signer.buildTxBytes(payment.sender, amount, BigInt(p.gasFee), data, timeout)
  verifyPayment(bytes, p, payment.sender, amount, BigInt(data.sequence), timeout)
  const hash = txHashFromBytes(bytes)
  const saved = await pool.query(
    `INSERT INTO wallet_attempts(hash,payment_id,signed_tx,sequence,timeout_height)
     VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [hash, payment.id, Buffer.from(bytes), String(data.sequence), String(timeout)],
  )
  if (saved.rowCount === 1) await signer.broadcastSync(bytes)
}
