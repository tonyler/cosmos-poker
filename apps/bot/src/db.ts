import type { Pool } from 'pg'

export async function getAnnouncement(
  pool: Pool,
  sngId: string,
): Promise<{ chat_id: bigint; message_id: bigint } | null> {
  const { rows } = await pool.query<{ chat_id: bigint; message_id: bigint }>(
    'SELECT chat_id, message_id FROM sng_announcements WHERE sng_id = $1',
    [sngId],
  )
  return rows[0] ?? null
}

export async function saveAnnouncement(
  pool: Pool,
  sngId: string,
  chatId: bigint,
  messageId: bigint,
): Promise<void> {
  await pool.query(
    `INSERT INTO sng_announcements (sng_id, chat_id, message_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (sng_id) DO UPDATE SET chat_id = $2, message_id = $3`,
    [sngId, String(chatId), String(messageId)],
  )
}

export async function getUserNotifications(pool: Pool, userId: string): Promise<boolean> {
  const { rows } = await pool.query<{ notifications_enabled: boolean }>(
    'SELECT notifications_enabled FROM users WHERE id = $1',
    [userId],
  )
  return rows[0]?.notifications_enabled ?? false
}

export async function setUserNotifications(
  pool: Pool,
  userId: string,
  enabled: boolean,
): Promise<void> {
  await pool.query('UPDATE users SET notifications_enabled = $2 WHERE id = $1', [userId, enabled])
}

export async function getUserSelfExclusion(pool: Pool, userId: string): Promise<Date | null> {
  const { rows } = await pool.query<{ self_excluded_until: Date | null }>(
    'SELECT self_excluded_until FROM users WHERE id = $1',
    [userId],
  )
  return rows[0]?.self_excluded_until ?? null
}

export async function setUserSelfExclusion(
  pool: Pool,
  userId: string,
  until: Date,
): Promise<void> {
  await pool.query('UPDATE users SET self_excluded_until = $2 WHERE id = $1', [userId, until])
}

export async function checkSelfExcluded(pool: Pool, userId: string): Promise<boolean> {
  const { rows } = await pool.query<{ self_excluded_until: Date | null }>(
    'SELECT self_excluded_until FROM users WHERE id = $1',
    [userId],
  )
  const until = rows[0]?.self_excluded_until
  return until != null && until > new Date()
}

export async function getTelegramIdForUserId(pool: Pool, userId: string): Promise<bigint | null> {
  const { rows } = await pool.query<{ telegram_id: bigint }>(
    'SELECT telegram_id FROM users WHERE id = $1',
    [userId],
  )
  return rows[0]?.telegram_id ?? null
}
