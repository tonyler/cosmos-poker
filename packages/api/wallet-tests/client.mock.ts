import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { api, atomicBuyIn, fundTicket, resetConfigCache } from '../../../apps/miniapp/src/lib/api.js'
import { requireMainnet, sponsoredBuyIn, validateWalletTicket } from '../../../apps/miniapp/src/lib/keplr.js'
import { chessApi } from '../../../apps/miniapp/src/lib/chessApi.js'

vi.mock('../../../apps/miniapp/src/lib/network.js', () => ({ getApiBase: () => '', getNetworkId: () => 'mock' }))
const load = createRequire(new URL('../../../apps/miniapp/package.json', import.meta.url))
const { SigningStargateClient } = load('@cosmjs/stargate')
const config = {
  walletEscrowEnabled: true,
  chainId: 'cosmoshub-4',
  denom: 'uatom',
  rpcUrl: 'mock',
  walletEscrowAddress: 'custody',
  walletFeeGranter: 'operator',
  coinDenom: 'ATOM',
  chainName: 'Cosmos Hub',
  depositAddress: 'legacy',
  bech32Prefix: 'cosmos',
  withdrawalFeeUatom: 0,
}
const ticket = {
  memo: 'M' + 'b'.repeat(32),
  sender: 'player',
  depositAddress: 'custody',
  amountUatom: '101',
  chainId: 'cosmoshub-4',
  denom: 'uatom',
  sponsor: 'operator',
  gasFee: '2500',
  gas: '100000',
  expiresAt: '2099-01-01T00:00:00Z',
}
const sign = vi.fn()
const getOfflineSignerAuto = vi.fn()
const send = vi.fn()
const fetchMock = vi.fn()
beforeEach(() => {
  resetConfigCache()
  vi.stubGlobal('fetch', fetchMock)
  getOfflineSignerAuto.mockResolvedValue({ signDirect: sign })
  vi.stubGlobal('window', {
    keplr: {
      enable: async () => {},
      getKey: async () => ({ bech32Address: 'player' }),
      getOfflineSignerAuto,
    },
  })
  sign.mockImplementation(async (_address, doc) => ({ signed: doc }))
  vi.spyOn(SigningStargateClient, 'connectWithSigner').mockImplementation(async (_rpc: any, signer: any) => ({
    getChainId: async () => 'cosmoshub-4',
    disconnect() {},
    async sendTokens(...args: unknown[]) {
      await signer.signDirect('player', {
        chainId: 'cosmoshub-4',
        authInfoBytes: new Uint8Array([1]),
        bodyBytes: new Uint8Array([2]),
      })
      return send(...args)
    },
  }))
  send.mockResolvedValue({ code: 0 })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})
const response = (value: unknown) => ({ ok: true, json: async () => value })
it('uses exact integer amounts and rejects edited or expired tickets before signing', () => {
  expect(atomicBuyIn('9007199254.740993')).toBe(9007199254740993n)
  for (const changes of [
    { sender: 'other' },
    { amountUatom: '102' },
    { chainId: 'other' },
    { denom: 'other' },
    { sponsor: 'custody' },
    { depositAddress: 'legacy' },
    { expiresAt: '2000-01-01' },
    { memo: 'bad' },
  ]) {
    expect(() => validateWalletTicket(config, { ...ticket, ...changes }, 101n, 'player')).toThrow()
  }
  expect(() => validateWalletTicket({ ...config, walletEscrowEnabled: false }, ticket, 101n, 'player')).toThrow()
  expect(() => requireMainnet({ ...config, chainId: 'chihuahua-1' })).toThrow(/Cosmos Hub mainnet/)
  expect(() => requireMainnet({ ...config, denom: 'uhuahua' })).toThrow(/Cosmos Hub mainnet/)
  expect(() => requireMainnet({ ...config, bech32Prefix: 'chihuahua' })).toThrow(/Cosmos Hub mainnet/)
})
it('requires an unchanged operator grant and transfer even when the signer mutates its input', async () => {
  for (const key of ['authInfoBytes', 'bodyBytes']) {
    sign.mockImplementationOnce(async (_address, doc) => {
      doc[key][0]++
      return { signed: doc }
    })
    const signed = vi.fn()
    await expect(sponsoredBuyIn(config, ticket, 101n, signed)).rejects.toThrow('changed')
    expect(signed).not.toHaveBeenCalled()
  }
  expect(send).not.toHaveBeenCalled()
})
it('releases a draft on wallet rejection and never broadcasts', async () => {
  fetchMock.mockResolvedValueOnce(response(config)).mockResolvedValueOnce(response({ ok: true }))
  sign.mockRejectedValueOnce(new Error('rejected'))
  await expect(fundTicket('token', 'game', ticket, 101n)).rejects.toThrow('rejected')
  expect(fetchMock.mock.calls[1][1].method).toBe('DELETE')
  expect(send).not.toHaveBeenCalled()
})
it('polls the same memo after a lost response and returns the funded game for both clients', async () => {
  for (const chess of [false, true]) {
    const path = chess ? '/api/chess' : '/api/sngs'
    fetchMock.mockImplementation(async (url, options) => {
      if (url === path && options.method === 'POST') return response({ ticket, id: 'game' })
      if (url === '/api/config') return response(config)
      if (url === '/api/wallet/' + ticket.memo && !options.method) return response({ status: 'held', id: 'game' })
      if (url === path + '/game') return response({ id: 'game', status: chess ? 'open' : 'registering' })
      throw new Error('Unexpected request')
    })
    send.mockRejectedValueOnce(new Error('offline'))
    const game = chess
      ? await chessApi.createMatch('token', '0.000101', { initialTimeMs: 60000, incrementMs: 0 }, false)
      : await api.createSng('token', '0.000101')
    expect(game.id).toBe('game')
    expect(send).toHaveBeenLastCalledWith(
      'player',
      'custody',
      [{ denom: 'uatom', amount: '101' }],
      { granter: 'operator', gas: '100000', amount: [{ denom: 'uatom', amount: '2500' }] },
      ticket.memo,
    )
  }
  expect(send).toHaveBeenCalledTimes(2)
  expect(fetchMock).toHaveBeenCalledTimes(8)
})
it('waits for pending player feegrant to become active before opening Keplr, and cancels cleanly if grant fails', async () => {
  const pendingTicket = { ...ticket, feegrantStatus: 'pending' as const }
  let polls = 0
  fetchMock.mockImplementation(async (url, options) => {
    if (url === '/api/wallet/' + ticket.memo && !options?.method) {
      polls++
      if (polls === 1) return response({ status: 'pending', id: 'game', feegrantStatus: 'pending' })
      if (polls === 2) return response({ status: 'pending', id: 'game', feegrantStatus: 'active' })
      return response({ status: 'held', id: 'game', feegrantStatus: 'active' })
    }
    if (url === '/api/config') return response(config)
    throw new Error('Unexpected request: ' + url)
  })
  await fundTicket('token', 'game', pendingTicket, 101n, { grantPollMs: 1, grantPollTries: 5 })
  expect(polls).toBe(3)
  expect(send).toHaveBeenCalledTimes(1)

  // Failed feegrant aborts and cancels ticket without opening Keplr
  send.mockClear()
  fetchMock.mockReset()
  fetchMock
    .mockResolvedValueOnce(response({ status: 'pending', id: 'game', feegrantStatus: 'failed', feegrantError: 'Sponsor fee reserve low' }))
    .mockResolvedValueOnce(response({ ok: true }))
  await expect(fundTicket('token', 'game', pendingTicket, 101n, { grantPollMs: 1, grantPollTries: 5 }))
    .rejects.toThrow('Sponsor fee reserve low')
  expect(fetchMock.mock.calls[1][1].method).toBe('DELETE')
  expect(send).not.toHaveBeenCalled()
})
it('sets preferNoSetFee and preferNoSetMemo during sponsored signing and restores defaultOptions on success and failure', async () => {
  const wallet = (window as unknown as { keplr: Record<string, any> }).keplr
  const initialOptions = { custom: 'keep', sign: { disableBalanceCheck: true, preferNoSetFee: false } }
  wallet.defaultOptions = initialOptions

  let seenDuringSign: unknown
  sign.mockImplementationOnce(async (_address, doc) => {
    seenDuringSign = wallet.defaultOptions
    return { signed: doc }
  })
  const onSigned = vi.fn()
  await sponsoredBuyIn(config, ticket, 101n, onSigned)
  expect(onSigned).toHaveBeenCalledTimes(1)
  expect(getOfflineSignerAuto).toHaveBeenLastCalledWith('cosmoshub-4', {
    preferNoSetFee: true,
    preferNoSetMemo: true,
  })
  expect(seenDuringSign).toEqual({
    custom: 'keep',
    sign: { disableBalanceCheck: true, preferNoSetFee: true, preferNoSetMemo: true },
  })
  expect(wallet.defaultOptions).toBe(initialOptions)

  // Also restore (deleting key if originally absent) when signing rejects
  delete wallet.defaultOptions
  let seenDuringReject: unknown
  sign.mockImplementationOnce(async () => {
    seenDuringReject = wallet.defaultOptions
    throw new Error('user rejected')
  })
  await expect(sponsoredBuyIn(config, ticket, 101n, vi.fn())).rejects.toThrow('user rejected')
  expect(seenDuringReject).toEqual({ sign: { preferNoSetFee: true, preferNoSetMemo: true } })
  expect('defaultOptions' in wallet).toBe(false)
})

it('hardens Keplr Mobile WebViews: tolerates frozen defaultOptions, falls back to getOfflineSigner, normalizes bytes, and times out hung RPC', async () => {
  // 1) Non-writable / frozen defaultOptions proxy must not throw before or after signing
  const fallbackSign = vi.fn(async (_address: string, doc: any) => ({
    signed: {
      ...doc,
      // Simulate a WebView bridge returning plain byte arrays instead of Uint8Array
      bodyBytes: Array.from(doc.bodyBytes),
      authInfoBytes: Array.from(doc.authInfoBytes),
    },
  }))
  const getOfflineSigner = vi.fn(() => ({ signDirect: fallbackSign }))
  const frozenWallet: Record<string, unknown> = {
    enable: async () => {},
    getKey: async () => ({ bech32Address: 'player' }),
    // Simulate getOfflineSignerAuto failing or returning amino-only signer without signDirect
    getOfflineSignerAuto: vi.fn(async () => ({ signAmino: vi.fn() })),
    getOfflineSigner,
  }
  Object.defineProperty(frozenWallet, 'defaultOptions', {
    get: () => Object.freeze({ sign: Object.freeze({ preferNoSetFee: false }) }),
    configurable: false,
  })
  vi.stubGlobal('window', { keplr: frozenWallet })

  const onSigned = vi.fn()
  await sponsoredBuyIn(config, ticket, 101n, onSigned)
  expect(onSigned).toHaveBeenCalledTimes(1)
  expect(getOfflineSigner).toHaveBeenCalledWith('cosmoshub-4', { preferNoSetFee: true, preferNoSetMemo: true })
  expect(fallbackSign).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledTimes(1)

  // 2) Hung SigningStargateClient.connectWithSigner times out, triggers DELETE with keepalive:true, and disconnects late client
  let resolveLateClient!: (c: any) => void
  const lateDisconnect = vi.fn()
  vi.spyOn(SigningStargateClient, 'connectWithSigner').mockImplementationOnce(
    () => new Promise((resolve) => { resolveLateClient = resolve }),
  )
  fetchMock
    .mockResolvedValueOnce(response(config))
    .mockResolvedValueOnce(response({ ok: true }))
  await expect(fundTicket('token', 'game', ticket, 101n, { connectTimeoutMs: 15 })).rejects.toThrow(/timed out/i)
  expect(fetchMock.mock.calls[1][0]).toBe('/api/wallet/' + ticket.memo)
  expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'DELETE', keepalive: true })
  resolveLateClient({ disconnect: lateDisconnect })
  await new Promise((r) => setTimeout(r, 5))
  expect(lateDisconnect).toHaveBeenCalledTimes(1)
})

it('survives brief /api/config blips via cache or retry, rejects changed escrow addresses, and exposes pending/cancel helpers', async () => {
  // 1) Warm cache with healthy config, then simulate a 6s /api/config blip (walletEscrowEnabled: false, same addresses)
  fetchMock.mockResolvedValueOnce(response(config))
  await api.config()

  fetchMock.mockImplementation(async (url, options) => {
    if (url === '/api/config') return response({ ...config, walletEscrowEnabled: false })
    if (url === '/api/wallet/' + ticket.memo && !options?.method) return response({ status: 'held', id: 'game' })
    throw new Error('Unexpected request: ' + url)
  })
  await fundTicket('token', 'game', ticket, 101n, { configRetryMs: 1, configRetries: 1 })
  expect(send).toHaveBeenCalledTimes(1)

  // 2) Security invariant: if /api/config returns a DIFFERENT escrow address while walletEscrowEnabled: false, NEVER trust cache!
  send.mockClear()
  fetchMock.mockReset()
  fetchMock
    .mockResolvedValueOnce(response({ ...config, walletEscrowEnabled: false, walletEscrowAddress: 'attacker' }))
    .mockResolvedValueOnce(response({ ...config, walletEscrowEnabled: false, walletEscrowAddress: 'attacker' }))
    .mockResolvedValueOnce(response({ ok: true }))
  await expect(
    fundTicket('token', 'game', ticket, 101n, { configRetryMs: 1, configRetries: 1 }),
  ).rejects.toThrow(/Invalid or expired sponsored buy-in/)
  expect(send).not.toHaveBeenCalled()
  const deleteCall = fetchMock.mock.calls.find((c) => c[1]?.method === 'DELETE')
  expect(deleteCall?.[1]).toMatchObject({ method: 'DELETE', keepalive: true })

  // 3) Cold cache recovers if /api/config flips back to enabled on retry
  resetConfigCache()
  fetchMock.mockReset()
  let cfgTries = 0
  fetchMock.mockImplementation(async (url, options) => {
    if (url === '/api/config') {
      cfgTries++
      return response({ ...config, walletEscrowEnabled: cfgTries >= 2 })
    }
    if (url === '/api/wallet/' + ticket.memo && !options?.method) return response({ status: 'held', id: 'game' })
    throw new Error('Unexpected request: ' + url)
  })
  await fundTicket('token', 'game', ticket, 101n, { configRetryMs: 1, configRetries: 2 })
  expect(cfgTries).toBe(2)
  expect(send).toHaveBeenCalledTimes(1)

  // 4) api.pendingWalletTicket & api.cancelWalletTicket helpers
  fetchMock.mockReset()
  const pendingPayload = {
    ...ticket,
    feegrantStatus: 'active' as const,
    feegrantError: null,
    gameType: 'poker',
    gameId: 'game-123',
  }
  fetchMock
    .mockResolvedValueOnce(response({ pending: pendingPayload }))
    .mockResolvedValueOnce(response({ pending: null }))
    .mockResolvedValueOnce(response({ ok: true }))

  expect(await api.pendingWalletTicket('tok')).toEqual(pendingPayload)
  expect(fetchMock.mock.calls[0][0]).toBe('/api/wallet/pending')
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: 'no-store' })

  expect(await api.pendingWalletTicket('tok')).toBeNull()

  expect(await api.cancelWalletTicket('tok', ticket.memo)).toEqual({ ok: true })
  expect(fetchMock.mock.calls[2][0]).toBe('/api/wallet/' + ticket.memo)
  expect(fetchMock.mock.calls[2][1]).toMatchObject({ method: 'DELETE', keepalive: true })
})
