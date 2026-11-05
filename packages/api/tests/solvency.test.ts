import { describe, it, expect, vi, beforeEach } from 'vitest'
import { runSolvencyCheck, getLastSolvency } from '../src/solvency-cron.js'

// ── Minimal doubles ───────────────────────────────────────────────────────────

function makePool(ledgerTotal: bigint, inFlight: bigint) {
  return {
    query: vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ total: ledgerTotal }] }) // ledger sum
      .mockResolvedValueOnce({ rows: [{ total: inFlight }] }), // in-flight
  }
}

function makeBalance(chainBalance: bigint) {
  return { getBalance: vi.fn().mockResolvedValue(chainBalance) }
}

const silentLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('runSolvencyCheck', () => {
  let notifyFn: ReturnType<typeof vi.fn>

  beforeEach(() => {
    notifyFn = vi.fn().mockResolvedValue(undefined)
    silentLog.info.mockClear()
    silentLog.error.mockClear()
  })

  it('does not fire notifier when ledger and chain balance match', async () => {
    await runSolvencyCheck(
      makePool(1_000_000n, 0n) as any,
      makeBalance(1_000_000n),
      'cosmos1test',
      0n,
      silentLog as any,
      notifyFn,
    )
    expect(notifyFn).not.toHaveBeenCalled()
    expect(getLastSolvency()?.ok).toBe(true)
    expect(getLastSolvency()?.drift).toBe('0')
  })

  it('fires notifier when chain balance is lower than ledger (negative drift)', async () => {
    await runSolvencyCheck(
      makePool(1_000_000n, 0n) as any,
      makeBalance(900_000n),
      'cosmos1test',
      0n,
      silentLog as any,
      notifyFn,
    )
    expect(notifyFn).toHaveBeenCalledOnce()
    expect(notifyFn).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'solvency_drift',
        driftUatom: '-100000',
        ledgerTotalUatom: '1000000',
        chainBalanceUatom: '900000',
      }),
    )
    expect(getLastSolvency()?.ok).toBe(false)
  })

  it('does not alert when the chain holds more than users are owed (positive drift)', async () => {
    await runSolvencyCheck(
      makePool(900_000n, 0n) as any,
      makeBalance(1_000_000n),
      'cosmos1test',
      0n,
      silentLog as any,
      notifyFn,
    )
    expect(notifyFn).not.toHaveBeenCalled()
    expect(getLastSolvency()?.drift).toBe('100000')
    expect(getLastSolvency()?.ok).toBe(true)
  })

  it('accounts for in-flight withdrawals when computing drift', async () => {
    // 1 000 000 ledger sum, 100 000 in-flight → expected chain = 1 100 000
    await runSolvencyCheck(
      makePool(1_000_000n, 100_000n) as any,
      makeBalance(1_100_000n),
      'cosmos1test',
      0n,
      silentLog as any,
      notifyFn,
    )
    expect(notifyFn).not.toHaveBeenCalled()
    expect(getLastSolvency()?.drift).toBe('0')
  })

  it('respects threshold — does not fire when drift is within threshold', async () => {
    await runSolvencyCheck(
      makePool(1_000_000n, 0n) as any,
      makeBalance(999_999n), // 1 uatom drift
      'cosmos1test',
      10n, // threshold 10 uatom
      silentLog as any,
      notifyFn,
    )
    expect(notifyFn).not.toHaveBeenCalled()
    expect(getLastSolvency()?.ok).toBe(true)
  })

  it('logs every run at info level', async () => {
    await runSolvencyCheck(
      makePool(0n, 0n) as any,
      makeBalance(0n),
      'cosmos1test',
      0n,
      silentLog as any,
      notifyFn,
    )
    expect(silentLog.info).toHaveBeenCalledOnce()
    const [obj, msg] = silentLog.info.mock.calls[0]
    expect(msg).toBe('solvency check')
    expect(obj).toMatchObject({ drift: '0' })
  })

  it('records checkedAt timestamp', async () => {
    await runSolvencyCheck(
      makePool(0n, 0n) as any,
      makeBalance(0n),
      'cosmos1test',
      0n,
      silentLog as any,
      notifyFn,
    )
    const result = getLastSolvency()
    expect(result).not.toBeNull()
    expect(new Date(result!.checkedAt).getTime()).toBeGreaterThan(0)
  })

  it('does not throw when reconcileSolvency fails — logs error instead', async () => {
    const brokenPool = { query: vi.fn().mockRejectedValue(new Error('db down')) }
    await expect(
      runSolvencyCheck(
        brokenPool as any,
        makeBalance(0n),
        'cosmos1test',
        0n,
        silentLog as any,
        notifyFn,
      ),
    ).resolves.toBeUndefined()
    expect(silentLog.error).toHaveBeenCalledOnce()
    expect(notifyFn).not.toHaveBeenCalled()
  })
})
