import { Redis } from 'ioredis'
import type { Lock } from './types.js'

const LOCK_TTL_S = 30

/**
 * Redis SET NX lock.
 * Uses a unique `owner` value so only the lock holder can renew/release.
 */
export class RedisLock implements Lock {
  constructor(
    private readonly redis: Redis,
    private readonly owner: string,
    private readonly key: string,
    private readonly ttl = LOCK_TTL_S,
  ) {}

  async acquire(): Promise<boolean> {
    const result = await this.redis.set(this.key, this.owner, 'EX', this.ttl, 'NX')
    return result === 'OK'
  }

  async renew(): Promise<void> {
    // Only renew if we still own it (handles edge case where TTL expired)
    const renewed = await this.redis.eval(
      'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("EXPIRE", KEYS[1], ARGV[2]) end return 0',
      1,
      this.key,
      this.owner,
      this.ttl,
    )
    // Continuing after a lost lease could make two watchers advance the cursor
    // concurrently. Stop this pass; idempotent deposits make its replay safe.
    if (Number(renewed) !== 1) throw new Error(`Lost Redis lock lease for ${this.key}`)
  }

  async release(): Promise<void> {
    await this.redis.eval(
      'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0',
      1,
      this.key,
      this.owner,
    )
  }
}
