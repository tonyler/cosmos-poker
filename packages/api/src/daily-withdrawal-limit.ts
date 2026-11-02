import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, dirname } from 'node:path'

const FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../daily-withdrawals.json')

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

function load(): { date: string; users: string[] } {
  try {
    const data = JSON.parse(readFileSync(FILE, 'utf8'))
    if (data.date === today()) return data
  } catch {}
  return { date: today(), users: [] }
}

export function hasWithdrawnToday(userId: string): boolean {
  return load().users.includes(userId)
}

export function recordWithdrawal(userId: string): void {
  const data = load()
  if (!data.users.includes(userId)) {
    data.users.push(userId)
    writeFileSync(FILE, JSON.stringify(data, null, 2))
  }
}
