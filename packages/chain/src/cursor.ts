import type { Pool } from 'pg'

/** The durable deposit cursor: the last block whose deposits are all committed. */
export async function getLastHeight(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ last_height: string }>(
    'SELECT last_height FROM chain_cursor WHERE id = 1',
  )
  if (!rows[0]) throw new Error('chain_cursor not initialised — run migrations')
  return Number(rows[0].last_height)
}

/** Record a finished poll: the new cursor and the chain height it was measured against. */
export async function recordPoll(pool: Pool, lastHeight: number, chainHeight: number): Promise<void> {
  await pool.query(
    `UPDATE chain_cursor
        SET last_height = $1, chain_height = $2, polled_at = now(),
            updated_at = CASE WHEN last_height = $1 THEN updated_at ELSE now() END
      WHERE id = 1`,
    [lastHeight, chainHeight],
  )
}

export interface WatcherHealth {
  lastHeight: number
  chainHeight: number | null
  lagBlocks: number | null
  polledAt: string | null
}

/** What /health reports. polledAt is null until the watcher has run once. */
export async function getWatcherHealth(pool: Pick<Pool, 'query'>): Promise<WatcherHealth | null> {
  const { rows } = await pool.query<{ last_height: string; chain_height: string | null; polled_at: Date | null }>(
    'SELECT last_height, chain_height, polled_at FROM chain_cursor WHERE id = 1',
  )
  const row = rows[0]
  if (!row) return null
  const lastHeight = Number(row.last_height)
  const chainHeight = row.chain_height == null ? null : Number(row.chain_height)
  return {
    lastHeight,
    chainHeight,
    lagBlocks: chainHeight == null ? null : chainHeight - lastHeight,
    polledAt: row.polled_at ? row.polled_at.toISOString() : null,
  }
}
