import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { extractDeposits, depositIdempotencyKey } from '../src/decoder.js'
import type { TxData } from '../src/types.js'

const require = createRequire(import.meta.url)

const DEPOSIT_ADDRESS = 'cosmos1deposit000000000000000000000000000000'

const msgSend: TxData = require('./fixtures/msg_send.json')
const msgSendMultiCoin: TxData = require('./fixtures/msg_send_multi_coin.json')
const msgMultiSend: TxData = require('./fixtures/msg_multi_send.json')
const msgSendFailed: TxData = require('./fixtures/msg_send_failed.json')

describe('extractDeposits', () => {
  it('extracts a single MsgSend deposit', () => {
    const deposits = extractDeposits(msgSend, DEPOSIT_ADDRESS)
    expect(deposits).toHaveLength(1)
    expect(deposits[0]).toMatchObject({
      txhash: msgSend.hash,
      msgIndex: 0,
      subIndex: 0,
      amount: 1_000_000n,
      memo: 'ALICE1',
    })
  })

  it('only extracts uatom from multi-coin MsgSend, ignores other denoms', () => {
    const deposits = extractDeposits(msgSendMultiCoin, DEPOSIT_ADDRESS)
    expect(deposits).toHaveLength(1)
    expect(deposits[0].amount).toBe(500_000n)
  })

  it('extracts the matching output from MsgMultiSend (subIndex = output index)', () => {
    const deposits = extractDeposits(msgMultiSend, DEPOSIT_ADDRESS)
    expect(deposits).toHaveLength(1)
    expect(deposits[0]).toMatchObject({
      msgIndex: 0,
      subIndex: 1, // second output
      amount: 2_000_000n,
    })
  })

  it('returns empty array for failed tx (code !== 0)', () => {
    expect(extractDeposits(msgSendFailed, DEPOSIT_ADDRESS)).toHaveLength(0)
  })

  it('returns empty array when toAddress does not match', () => {
    const deposits = extractDeposits(msgSend, 'cosmos1other000000000000000000000000000000')
    expect(deposits).toHaveLength(0)
  })
})

describe('depositIdempotencyKey', () => {
  it('builds a deterministic key', () => {
    expect(depositIdempotencyKey('TXHASH', 0, 0)).toBe('deposit:TXHASH:0:0')
    expect(depositIdempotencyKey('TXHASH', 2, 3)).toBe('deposit:TXHASH:2:3')
  })
})
