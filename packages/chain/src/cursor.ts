import type { Pool } from 'pg'

/** Read the durable deposit cursor. Kept small so tests and recovery tools use the same SQL. */
export async function getLastHeight(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ last_height: string }>(
    'SELECT last_height FROM chain_cursor WHERE id = 1',
  )
  if (!rows[0]) throw new Error('chain_cursor not initialised — run migrations')
  return Number(rows[0].last_height)
}

export async function advanceCursor(pool: Pool, height: number): Promise<void> {
  await pool.query(
    'UPDATE chain_cursor SET last_height = $1, updated_at = now() WHERE id = 1',
    [height],
  )
}
