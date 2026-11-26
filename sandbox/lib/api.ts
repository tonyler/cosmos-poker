/**
 * Scripted API client for fake users. Signs in through the real wallet flow
 * (each fake user has a fixed key, see wallet.ts) via the sandbox front door,
 * and caches session tokens in $SANDBOX_STATE/tokens.json because sign-in is
 * rate-limited to 10 a minute per wallet.
 */
import fs from 'node:fs'
import path from 'node:path'
import { resolveUser, type FakeUser } from './users.js'
import { walletLogin } from './wallet.js'

export const WEB = `http://127.0.0.1:${process.env.SANDBOX_WEB_PORT ?? 8088}`
const STATE = process.env.SANDBOX_STATE ?? path.resolve(import.meta.dirname, '../.data')
const TOKENS = path.join(STATE, 'tokens.json')

type Cache = Record<string, { token: string; expiresAt?: string }>
const readCache = (): Cache => { try { return JSON.parse(fs.readFileSync(TOKENS, 'utf8')) } catch { return {} } }
const writeCache = (c: Cache) => { fs.mkdirSync(STATE, { recursive: true }); fs.writeFileSync(TOKENS, JSON.stringify(c, null, 2)) }

async function http(method: string, p: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers.authorization = `Bearer ${token}`
  const res = await fetch(`${WEB}/poker${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  let data: unknown = text
  try { data = JSON.parse(text) } catch { /* not json */ }
  return { status: res.status, ok: res.ok, data }
}

export async function login(user: FakeUser): Promise<string> {
  const { token, expiresAt } = await walletLogin((method, p, body) => http(method, p, body), user)
  const c = readCache(); c[String(user.id)] = { token, expiresAt }; writeCache(c)
  return token
}

/** Session token for a fake user; reuses a cached one while it still works. */
export async function token(nameOrId: string | FakeUser): Promise<string> {
  const user = typeof nameOrId === 'string' ? resolveUser(nameOrId) : nameOrId
  const cached = readCache()[String(user.id)]
  if (cached && (await http('GET', '/api/me', undefined, cached.token)).status === 200) return cached.token
  return login(user)
}

/** Call the API as a fake user. Path is the API path, e.g. "/api/me". */
export async function api(nameOrId: string, method: string, p: string, body?: unknown) {
  return http(method.toUpperCase(), p, body, await token(nameOrId))
}
