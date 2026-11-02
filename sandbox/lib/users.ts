/**
 * Fake Telegram users for the sandbox. IDs live in the 910000 range so they
 * never collide with real Telegram users, the house account (0) or the free
 * table bots (negative ids).
 */
export interface FakeUser {
  id: number
  first_name: string
  last_name?: string
  username: string
  language_code: string
}

export const USERS: Record<string, FakeUser> = {
  alice: { id: 910001, first_name: 'Alice', username: 'alice_sb', language_code: 'en' },
  bob:   { id: 910002, first_name: 'Bob',   username: 'bob_sb',   language_code: 'en' },
  carol: { id: 910003, first_name: 'Carol', username: 'carol_sb', language_code: 'en' },
  dave:  { id: 910004, first_name: 'Dave',  username: 'dave_sb',  language_code: 'en' },
  erin:  { id: 910005, first_name: 'Erin',  username: 'erin_sb',  language_code: 'en' },
  frank: { id: 910006, first_name: 'Frank', username: 'frank_sb', language_code: 'en' },
  gina:  { id: 910007, first_name: 'Gina',  username: 'gina_sb',  language_code: 'en' },
  hank:  { id: 910008, first_name: 'Hank',  username: 'hank_sb',  language_code: 'en' },
  ivy:   { id: 910009, first_name: 'Ivy',   username: 'ivy_sb',   language_code: 'en' },
}

/** Resolve a name ("alice") or a numeric Telegram id ("910123") to a fake user. */
export function resolveUser(nameOrId: string): FakeUser {
  const key = nameOrId.toLowerCase()
  if (USERS[key]) return USERS[key]
  if (/^\d+$/.test(nameOrId)) {
    const id = Number(nameOrId)
    const known = Object.values(USERS).find(u => u.id === id)
    return known ?? { id, first_name: `User${id}`, username: `user${id}`, language_code: 'en' }
  }
  throw new Error(`Unknown sandbox user "${nameOrId}". Use one of: ${Object.keys(USERS).join(', ')} or a numeric id.`)
}
