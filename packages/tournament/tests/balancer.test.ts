import { describe, it, expect } from 'vitest'
import { computeRebalanceMoves, shouldMergeTables, assignTournamentSeats } from '../src/balancer.js'
import type { TableSummary } from '../src/types.js'

function makeTable(tableId: string, count: number): TableSummary {
  return {
    tableId,
    players: Array.from({ length: count }, (_, i) => ({ userId: `u${tableId}-${i}`, chips: 1000 })),
  }
}

describe('computeRebalanceMoves', () => {
  it('returns empty when 1 table', () => {
    expect(computeRebalanceMoves([makeTable('A', 5)])).toEqual([])
  })

  it('returns empty when already balanced (equal)', () => {
    const moves = computeRebalanceMoves([makeTable('A', 4), makeTable('B', 4)])
    expect(moves).toHaveLength(0)
  })

  it('returns empty when differ by exactly 1', () => {
    const moves = computeRebalanceMoves([makeTable('A', 5), makeTable('B', 4)])
    expect(moves).toHaveLength(0)
  })

  it('moves 1 player when tables differ by 2', () => {
    const tables = [makeTable('A', 6), makeTable('B', 4)]
    const moves = computeRebalanceMoves(tables)
    expect(moves).toHaveLength(1)
    expect(moves[0]!.fromTableId).toBe('A')
    expect(moves[0]!.toTableId).toBe('B')
  })

  it('balances 3 tables', () => {
    const tables = [makeTable('A', 7), makeTable('B', 4), makeTable('C', 4)]
    const moves = computeRebalanceMoves(tables)
    // After: A=5, B=5, C=5 — 2 moves needed (A→B, A→C)
    expect(moves).toHaveLength(2)
    expect(moves.every(m => m.fromTableId === 'A')).toBe(true)
  })

  it('does not mutate the input arrays', () => {
    const tables = [makeTable('A', 6), makeTable('B', 4)]
    const originalLengths = tables.map(t => t.players.length)
    computeRebalanceMoves(tables)
    expect(tables.map(t => t.players.length)).toEqual(originalLengths)
  })
})

describe('shouldMergeTables', () => {
  it('returns null when players fill tables evenly', () => {
    const tables = [makeTable('A', 9), makeTable('B', 9)]
    expect(shouldMergeTables(tables, 9)).toBeNull()
  })

  it('returns null when players barely fit on current count', () => {
    // 10 players, 2 tables of 9 — already need 2 tables
    const tables = [makeTable('A', 5), makeTable('B', 5)]
    expect(shouldMergeTables(tables, 9)).toBeNull()
  })

  it('triggers merge when all fit on 1 table', () => {
    const tables = [makeTable('A', 5), makeTable('B', 4)]
    const plan = shouldMergeTables(tables, 9)
    expect(plan).not.toBeNull()
    expect(plan!.closingTableIds).toHaveLength(1)
    expect(plan!.receivingTableIds).toHaveLength(1)
    expect(plan!.moves).toHaveLength(4)  // 4 players moved from smaller table
  })

  it('picks the table with more players to survive', () => {
    const tables = [makeTable('A', 6), makeTable('B', 3)]
    const plan = shouldMergeTables(tables, 9)!
    expect(plan.receivingTableIds).toContain('A')
    expect(plan.closingTableIds).toContain('B')
  })

  it('handles 3→2 table merge', () => {
    // 3 tables of 5 players = 15 players; maxPerTable 9 → need 2 tables
    const tables = [makeTable('A', 5), makeTable('B', 5), makeTable('C', 5)]
    const plan = shouldMergeTables(tables, 9)!
    expect(plan.closingTableIds).toHaveLength(1)
    expect(plan.receivingTableIds).toHaveLength(2)
    expect(plan.moves).toHaveLength(5)
  })
})

describe('assignTournamentSeats', () => {
  it('assigns 9 players to 1 table', () => {
    const ids = Array.from({ length: 9 }, (_, i) => `u${i}`)
    const seats = assignTournamentSeats(ids, 9)
    const tableIndices = new Set(seats.map(s => s.tableIndex))
    expect(tableIndices.size).toBe(1)
    expect(seats.every(s => s.tableIndex === 0)).toBe(true)
  })

  it('assigns 18 players to 2 tables', () => {
    const ids = Array.from({ length: 18 }, (_, i) => `u${i}`)
    const seats = assignTournamentSeats(ids, 9)
    const table0 = seats.filter(s => s.tableIndex === 0)
    const table1 = seats.filter(s => s.tableIndex === 1)
    expect(table0).toHaveLength(9)
    expect(table1).toHaveLength(9)
  })

  it('distributes 10 players across 2 tables (5+5)', () => {
    const ids = Array.from({ length: 10 }, (_, i) => `u${i}`)
    const seats = assignTournamentSeats(ids, 9)
    const counts = new Map<number, number>()
    for (const s of seats) counts.set(s.tableIndex, (counts.get(s.tableIndex) ?? 0) + 1)
    expect([...counts.values()].every(c => c === 5)).toBe(true)
  })

  it('assigns unique seat indices within each table', () => {
    const ids = Array.from({ length: 18 }, (_, i) => `u${i}`)
    const seats = assignTournamentSeats(ids, 9)
    for (const tableIndex of [0, 1]) {
      const tableSeatIndices = seats.filter(s => s.tableIndex === tableIndex).map(s => s.seatIndex)
      expect(new Set(tableSeatIndices).size).toBe(tableSeatIndices.length)
    }
  })

  it('assigns every player exactly once', () => {
    const ids = Array.from({ length: 27 }, (_, i) => `u${i}`)
    const seats = assignTournamentSeats(ids, 9)
    expect(seats).toHaveLength(27)
    expect(new Set(seats.map(s => s.userId)).size).toBe(27)
  })
})
