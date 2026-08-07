import { Redis } from 'ioredis'
import type { Lock } from './types.js'

const LOCK_KEY = 'chain:watcher:lock'
const LOCK_TTL_S = 30

/**
 * Redis SET NX lock.
 * Uses a unique `owner` value so only the lock holder can renew/release.
 */
export class RedisLock implements Lock {
  constructor(
    private readonly redis: Redis,
    private readonly owner: string,
    private readonly ttl = LOCK_TTL_S,
  ) {}

  async acquire(): Promise<boolean> {
    const result = await this.redis.set(LOCK_KEY, this.owner, 'NX', 'EX', this.ttl)
    return result === 'OK'
  }

  async renew(): Promise<void> {
    // Only renew if we still own it (handles edge case where TTL expired)
    const current = await this.redis.get(LOCK_KEY)
    if (current === this.owner) await this.redis.expire(LOCK_KEY, this.ttl)
  }

  async release(): Promise<void> {
    const current = await this.redis.get(LOCK_KEY)
    if (current === this.owner) await this.redis.del(LOCK_KEY)
  }
}
