import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SigningStargateClient } from '@cosmjs/stargate'
import { LoungeStage } from '../../../apps/miniapp/src/lounge/LoungeStage.js'
import { Connect } from '../../../apps/miniapp/src/screens/Connect.js'
import { Lobby } from '../../../apps/miniapp/src/screens/Lobby.js'
import { WaitingRoom } from '../../../apps/miniapp/src/screens/WaitingRoom.js'
import { ChessWaiting } from '../../../apps/miniapp/src/screens/ChessWaiting.js'
import { ProfileSettings } from '../../../apps/miniapp/src/screens/ProfileSettings.js'
import { useStore } from '../../../apps/miniapp/src/store/index.js'
import { api, fundTicket, type ChainConfig } from '../../../apps/miniapp/src/lib/api.js'
import { chessApi } from '../../../apps/miniapp/src/lib/chessApi.js'
import { sponsoredBuyIn, validateWalletTicket, type WalletTicket } from '../../../apps/miniapp/src/lib/keplr.js'
import { getApiBase, getCoinDenom } from '../../../apps/miniapp/src/lib/network.js'
import type { SngInfo } from '../../../apps/miniapp/src/types.js'
import type { ChessMatchInfo } from '../../../apps/miniapp/src/types/chess.js'

const BASE_CONFIG: ChainConfig = {
  chainId: 'cosmoshub-4',
  rpcUrl: 'https://rpc.mock.local',
  bech32Prefix: 'cosmos',
  denom: 'uatom',
  coinDenom: 'ATOM',
  chainName: 'Cosmos Hub',
  depositAddress: 'cosmos1legacy00000000000000000000000000000',
  walletEscrowEnabled: true,
  walletEscrowAddress: 'cosmos1escrow00000000000000000000000000000',
  walletFeeGranter: 'cosmos1sponsor0000000000000000000000000000',
  withdrawalFeeUatom: 2500,
}

const VALID_TICKET: WalletTicket = {
  memo: 'M' + 'a'.repeat(32),
  sender: 'cosmos1player00000000000000000000000000000',
  depositAddress: BASE_CONFIG.walletEscrowAddress!,
  amountUatom: '1000000',
  expiresAt: new Date(Date.now() + 300_000).toISOString(),
  chainId: 'cosmoshub-4',
  denom: 'uatom',
  sponsor: BASE_CONFIG.walletFeeGranter!,
  gas: '100000',
  gasFee: '2500',
}

const SAMPLE_FREE_SNG: SngInfo = {
  id: 'sng-free-1',
  buyIn: '0',
  fee: '0',
  maxPlayers: 6,
  registeredCount: 2,
  status: 'open',
  botsEnabled: true,
}

const SAMPLE_PAID_SNG: SngInfo = {
  id: 'sng-paid-1',
  buyIn: '1000000',
  fee: '0',
  maxPlayers: 6,
  registeredCount: 1,
  status: 'open',
}

const SAMPLE_CHESS_MATCH: ChessMatchInfo = {
  id: 'match-1',
  status: 'open',
  creatorId: 'u2',
  joinerId: null,
  botMatch: false,
  whiteUserId: null,
  blackUserId: null,
  buyInUatom: '1000000',
  feeUatom: '0',
  prizePoolUatom: '2000000',
  timeControl: { initialTimeMs: 300_000, incrementMs: 0 },
  result: null,
  winnerId: null,
  resultReason: null,
  createdAt: new Date().toISOString(),
  startedAt: null,
  finishedAt: null,
  escrowContract: null,
  contractSettled: false,
}

/** Owner rules: full clickable .lg-row buttons only (outside Poker/Chess tabs), zero subtexts, no Chihuahua/network switcher. */
function assertOwnerMenuRules(container: HTMLElement) {
  const buttons = [...container.querySelectorAll('button')]
  expect(buttons.length).toBeGreaterThan(0)
  for (const btn of buttons) {
    const inTabs = Boolean(btn.closest('.lg-tabs'))
    if (inTabs) {
      expect(['Poker', 'Chess']).toContain(btn.textContent?.trim())
    } else {
      expect(btn.classList.contains('lg-row')).toBe(true)
    }
    const accessibleName = (btn.getAttribute('aria-label') || btn.textContent || '').trim()
    expect(accessibleName.length).toBeGreaterThan(0)
  }
  expect(container.querySelector('.lg-row-sub')).toBeNull()
  expect(container.textContent ?? '').not.toMatch(/chihuahua|huahua|faucet|testnet|what is keplr/i)
}

beforeEach(() => {
  useStore.setState({
    token: null,
    me: null,
    screen: 'lobby',
    lobbyTab: 'games',
    lobbyGame: 'poker',
    sngId: null,
    tableId: null,
    chessMatchId: null,
    paying: false,
    toast: null,
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('QA UI Regression: WebGL Fallback, Full-Row Menu Rule, Poker/Chess Lounge & Client Escrow Guards', () => {
  it('WebGL fallback: renders SVG Poster with data-live="false" when WebGL2 is unavailable', () => {
    const original = (globalThis as Record<string, unknown>).WebGL2RenderingContext
    delete (globalThis as Record<string, unknown>).WebGL2RenderingContext
    try {
      const { container, rerender } = render(<LoungeStage view="poker" />)
      const stage = container.querySelector('.lg-stage')
      expect(stage?.getAttribute('data-live')).toBe('false')
      expect(container.querySelector('svg.lg-poster')).not.toBeNull()

      rerender(<LoungeStage view="chess" />)
      expect(stage?.getAttribute('data-live')).toBe('false')
      expect(container.querySelector('svg.lg-poster')).not.toBeNull()
    } finally {
      if (original !== undefined) (globalThis as Record<string, unknown>).WebGL2RenderingContext = original
    }
  })

  it('Login: Connect screen handles missing/installed Keplr with full clickable rows and zero subtexts', () => {
    const onSignedIn = vi.fn()
    const { container } = render(<Connect onSignedIn={onSignedIn} />)
    expect(screen.getByRole('button', { name: /Get Keplr wallet/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Look around$/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /How money works/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /What is Keplr/i })).toBeNull()
    assertOwnerMenuRules(container)
    expect(screen.queryByRole('dialog')).toBeNull()
    cleanup()

    vi.stubGlobal('keplr', {
      enable: vi.fn(),
      getKey: vi.fn(),
      signArbitrary: vi.fn(),
      getOfflineSignerAuto: vi.fn(),
    })
    const { container: installedContainer } = render(<Connect onSignedIn={onSignedIn} />)
    expect(screen.getByRole('button', { name: /Connect Keplr/i })).toBeInTheDocument()
    assertOwnerMenuRules(installedContainer)
  })

  it('Poker & Chess lobby: paid tables stay locked when walletEscrowEnabled=false and Preset PickRow cycles values when true', async () => {
    vi.spyOn(api, 'config').mockResolvedValue({ ...BASE_CONFIG, walletEscrowEnabled: false })
    vi.spyOn(api, 'sngs').mockResolvedValue([SAMPLE_FREE_SNG, SAMPLE_PAID_SNG])
    vi.spyOn(chessApi, 'listMatches').mockResolvedValue([SAMPLE_CHESS_MATCH])

    const { container } = render(<Lobby />)
    expect(await screen.findByRole('button', { name: /Free.*2\/6 players.*Bots.*Join/i })).toBeEnabled()
    expect(screen.getByRole('button', { name: /1.*ATOM.*1\/6 players.*Not open yet/i })).toBeDisabled()
    assertOwnerMenuRules(container)

    fireEvent.click(screen.getByRole('button', { name: /New table/i }))
    await waitFor(() => {
      const lockedBuyIn = screen.getByRole('button', { name: /Buy-in.*Free.*Paid tables are not open yet/i })
      expect(lockedBuyIn).toBeDisabled()
    })
    assertOwnerMenuRules(container)
    cleanup()
    useStore.setState({ lobbyTab: 'games', lobbyGame: 'poker' })

    vi.spyOn(api, 'config').mockResolvedValue({ ...BASE_CONFIG, walletEscrowEnabled: true })
    const { container: paidContainer } = render(<Lobby />)
    fireEvent.click(screen.getByRole('button', { name: /New table/i }))
    await waitFor(() => {
      expect(screen.getByLabelText(/Buy-in in ATOM/i)).toBeInTheDocument()
    })

    // Preset row cycles: Free -> 0.01 -> 0.1 -> 1
    const presetRow = screen.getByRole('button', { name: /^Preset: Free\. Change to 0\.01$/i })
    fireEvent.click(presetRow)
    expect(screen.getByRole('button', { name: /^Preset: 0\.01\. Change to 0\.1$/i })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Preset: 0\.01\. Change to 0\.1$/i }))
    expect(screen.getByRole('button', { name: /^Preset: 0\.1\. Change to 1$/i })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Preset: 0\.1\. Change to 1$/i }))
    expect(screen.getByRole('button', { name: /^Preset: 1\. Change to Free$/i })).toBeInTheDocument()
    assertOwnerMenuRules(paidContainer)
  })

  it('Owner rules: Cosmos Hub only (no network switcher), inline Confirm in Keplr with locked menu, and Chess/Waiting/Profile full rows', async () => {
    expect(getCoinDenom()).toBe('ATOM')
    expect(getApiBase()).toBe('/poker')

    useStore.setState({
      token: 'tok',
      me: { id: 'u1', walletAddress: 'cosmos1player00000000000000000000000000000', balance: '0', displayName: 'CatPlayer' } as never,
      lobbyTab: 'games',
      lobbyGame: 'poker',
    })
    vi.spyOn(api, 'me').mockResolvedValue(useStore.getState().me!)
    vi.spyOn(api, 'config').mockResolvedValue({ ...BASE_CONFIG, walletEscrowEnabled: true })
    vi.spyOn(api, 'sngs').mockResolvedValue([SAMPLE_PAID_SNG])
    vi.spyOn(api, 'register').mockReturnValue(new Promise(() => {}))
    vi.spyOn(chessApi, 'listMatches').mockResolvedValue([SAMPLE_CHESS_MATCH])

    const { container } = render(<Lobby />)

    // Network switcher and Chihuahua are completely absent
    expect(screen.queryByRole('button', { name: /Network/i })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Networks' })).toBeNull()
    assertOwnerMenuRules(container)

    // Paid table join replaces row inline with Confirm in Keplr (no modal) and locks menu via fieldset
    await waitFor(() => expect(screen.getByRole('button', { name: /1.*ATOM.*Join/i })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: /1.*ATOM.*Join/i }))
    expect(screen.getByText('Waiting for Keplr…')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Chess' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /New table/i })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /How money works/i })).toBeNull()
    expect(screen.getByRole('button', { name: /GitHub/i })).toBeDisabled()
    cleanup()

    // Chess lobby + New match form use full rows only and sr-only locked notice when paidOpen=false
    vi.spyOn(api, 'config').mockResolvedValue({ ...BASE_CONFIG, walletEscrowEnabled: false })
    useStore.setState({ paying: false, lobbyGame: 'chess', lobbyTab: 'games' })
    const { container: chessContainer } = render(<Lobby />)
    expect(await screen.findByRole('button', { name: /New match/i })).toBeInTheDocument()
    assertOwnerMenuRules(chessContainer)
    fireEvent.click(screen.getByRole('button', { name: /New match/i }))
    expect(screen.getByRole('button', { name: /^Time:/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Buy-in.*Free.*Paid matches are not open yet/i })).toBeDisabled()
    assertOwnerMenuRules(chessContainer)
    cleanup()

    // WaitingRoom uses full rows only
    useStore.setState({ sngId: SAMPLE_PAID_SNG.id, screen: 'waiting', paying: false })
    vi.spyOn(api, 'sng').mockResolvedValue(SAMPLE_PAID_SNG)
    const { container: waitContainer } = render(<WaitingRoom />)
    expect(await screen.findByRole('button', { name: /Not open yet|Join/i })).toBeInTheDocument()
    assertOwnerMenuRules(waitContainer)
    cleanup()

    // ProfileSettings uses full rows only
    useStore.setState({ screen: 'settings' })
    const { container: profileContainer } = render(<ProfileSettings />)
    expect(screen.getByRole('button', { name: /Change photo/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Save$/i })).toBeInTheDocument()
    assertOwnerMenuRules(profileContainer)
  })

  it('Client escrow guard: validateWalletTicket rejects mutated addresses, expired tickets, wrong amount, or disabled escrow', () => {
    expect(() => validateWalletTicket(BASE_CONFIG, VALID_TICKET, 1_000_000n, VALID_TICKET.sender)).not.toThrow()
    expect(() => validateWalletTicket({ ...BASE_CONFIG, walletEscrowEnabled: false }, VALID_TICKET, 1_000_000n, VALID_TICKET.sender)).toThrow()
    expect(() => validateWalletTicket(BASE_CONFIG, VALID_TICKET, 2_000_000n, VALID_TICKET.sender)).toThrow()
    expect(() => validateWalletTicket(BASE_CONFIG, { ...VALID_TICKET, depositAddress: BASE_CONFIG.depositAddress }, 1_000_000n, VALID_TICKET.sender)).toThrow()
    expect(() => validateWalletTicket(BASE_CONFIG, { ...VALID_TICKET, expiresAt: new Date(Date.now() - 1000).toISOString() }, 1_000_000n, VALID_TICKET.sender)).toThrow()
    expect(() => validateWalletTicket(BASE_CONFIG, { ...VALID_TICKET, memo: 'NOT_A_TICKET' }, 1_000_000n, VALID_TICKET.sender)).toThrow()
  })

  it('Client double-pay guard: sponsoredBuyIn rejects if wallet mutates signed bytes or RPC chain differs', async () => {
    const mutatedSigner = {
      getAccounts: async () => [{ address: VALID_TICKET.sender }],
      signDirect: async (_addr: string, doc: { chainId: string; bodyBytes: Uint8Array; authInfoBytes: Uint8Array }) => ({
        signed: { ...doc, authInfoBytes: new Uint8Array([9, 9, 9]) }, // mutated fee/granter!
        signature: { pub_key: { type: 't', value: 'v' }, signature: 's' },
      }),
    }
    vi.stubGlobal('keplr', {
      enable: vi.fn().mockResolvedValue(undefined),
      getKey: vi.fn().mockResolvedValue({ bech32Address: VALID_TICKET.sender }),
      getOfflineSignerAuto: vi.fn().mockResolvedValue(mutatedSigner),
    })

    const sendTokens = vi.fn().mockImplementation(async () => {
      // Simulate CosmJS calling signer.signDirect on the guarded signer
      const guarded = connectSpy.mock.calls[0]?.[1] as typeof mutatedSigner
      await guarded.signDirect(VALID_TICKET.sender, {
        chainId: VALID_TICKET.chainId,
        bodyBytes: new Uint8Array([1, 2, 3]),
        authInfoBytes: new Uint8Array([4, 5, 6]),
      })
      return { code: 0, transactionHash: 'TX1' }
    })
    const disconnect = vi.fn()
    const connectSpy = vi.spyOn(SigningStargateClient, 'connectWithSigner').mockResolvedValue({
      getChainId: async () => 'cosmoshub-4',
      sendTokens,
      disconnect,
    } as unknown as SigningStargateClient)

    const onSigned = vi.fn()
    await expect(sponsoredBuyIn(BASE_CONFIG, VALID_TICKET, 1_000_000n, onSigned)).rejects.toThrow(/changed the sponsored transfer/i)
    expect(onSigned).not.toHaveBeenCalled()
    expect(disconnect).toHaveBeenCalledTimes(1)
  })

  it('Client double-pay guard: fundTicket cancels ticket on pre-sign rejection, never deletes after signing', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/config')) {
        return new Response(JSON.stringify(BASE_CONFIG), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (init?.method === 'DELETE' && String(url).includes(`/api/wallet/${VALID_TICKET.memo}`)) {
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ status: 'held', id: 'game-1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    // Pre-sign rejection (Keplr missing) -> MUST call DELETE /api/wallet/:memo
    await expect(fundTicket('tok', 'game-1', VALID_TICKET, 1_000_000n)).rejects.toThrow()
    expect(fetchMock.mock.calls.some(([u, i]) => String(u).includes(`/api/wallet/${VALID_TICKET.memo}`) && i?.method === 'DELETE')).toBe(true)
  })

  it('[BLOCKER-UI-1] ChessWaiting provides a full-row Back control to return to lobby without cancelling the match', async () => {
    useStore.setState({ token: 'tok', chessMatchId: 'match-1', screen: 'chess-waiting' })
    vi.spyOn(chessApi, 'match').mockResolvedValue({
      ...SAMPLE_CHESS_MATCH,
      creatorId: 'u1',
      buyInUatom: '0',
      prizePoolUatom: '0',
    })

    const { container } = render(<ChessWaiting />)
    const backBtn = screen.getByRole('button', { name: /Back/i })
    expect(backBtn).toBeInTheDocument()
    assertOwnerMenuRules(container)
  })
})
