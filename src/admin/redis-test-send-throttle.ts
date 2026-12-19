/**
 * @fileoverview {@link ITestSendThrottle} on Redis: `SET key token NX EX ttl` to take the slot and
 * one `EVAL` to free it, so the slot is never freed by anyone but its holder.
 * @layer admin
 */

import { randomBytes } from 'node:crypto'

import type { RedisLike } from '@bymax-one/nest-notification'

import type { ITestSendThrottle } from './test-send-throttle'

/** Deletes the key only while it still holds the caller's token. */
export const RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end"

/** The milliseconds a key has left: `-2` when it does not exist, `-1` when it has no expiry. */
export const REMAINING_SCRIPT = "return redis.call('pttl', KEYS[1])"

/** The bundled Redis {@link ITestSendThrottle}; the client is the host's (ioredis fits). */
export class RedisTestSendThrottle implements ITestSendThrottle {
  /** @param redis - A client with `set` (`EX`, `NX`) and `eval`. */
  constructor(private readonly redis: Pick<RedisLike, 'set' | 'eval'>) {}

  /** @inheritdoc */
  async tryAcquire(key: string, ttlSeconds: number): Promise<string | null> {
    const token = randomBytes(24).toString('hex')
    const reply = await this.redis.set(key, token, 'EX', ttlSeconds, 'NX')
    return reply === 'OK' ? token : null
  }

  /** @inheritdoc */
  async release(key: string, token: string): Promise<void> {
    await this.redis.eval(RELEASE_SCRIPT, 1, key, token)
  }

  /** @inheritdoc */
  async remainingSeconds(key: string): Promise<number | null> {
    const left = await this.redis.eval(REMAINING_SCRIPT, 1, key)
    return typeof left === 'number' && left > 0 ? Math.ceil(left / 1000) : null
  }
}
