import { z } from 'zod'

const schema = z.object({
  BOT_TOKEN: z.string().min(1),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  ANNOUNCEMENT_CHAT_ID: z.coerce.bigint(),
  ADMIN_TELEGRAM_ID: z.coerce.bigint(),
  BOT_USERNAME: z.string().min(1),
  MINIAPP_NAME: z.string().min(1),
  DEPOSIT_ADDRESS: z.string().min(1),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'silent']).default('info'),
})

export type Config = z.infer<typeof schema>

export function loadConfig(env = process.env): Config {
  const r = schema.safeParse(env)
  if (!r.success) {
    console.error('Bot config invalid:', r.error.flatten().fieldErrors)
    process.exit(1)
  }
  return r.data
}
