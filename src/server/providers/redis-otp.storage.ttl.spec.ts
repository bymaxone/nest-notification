/**
 * @fileoverview Pins the cooldown lock of RedisOtpStorage against a Redis double that refuses what
 * Redis refuses: an `EX` that is not an integer of seconds. A cooldown is host configuration and
 * `0.5` or `1.5` is a number the validator accepts, so the sink must round it up, as the other
 * expiries of the file are, and never hand Redis a fraction.
 * @layer infrastructure
 */

import { validateOptions } from '../config/validate-options'
import type { IOtpStorage } from '../interfaces'

import type { RedisLike } from './redis-otp.storage'
import { RedisOtpStorage } from './redis-otp.storage'

/** What Redis answers to `SET key value EX <seconds> NX` when the seconds are not an integer. */
const NOT_AN_INTEGER = 'ERR value is not an integer or out of range'

/**
 * A client whose `set` is strict about `EX` the way Redis is, and whose other commands are never
 * reached by a cooldown.
 */
class StrictExRedis implements RedisLike {
  readonly sets: Array<{ key: string; seconds: number }> = []

  async get(): Promise<string | null> {
    return null
  }

  async set(key: string, _value: string, ...args: Array<string | number>): Promise<'OK' | null> {
    const seconds = args[1]
    if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds < 1) {
      throw new Error(NOT_AN_INTEGER)
    }
    this.sets.push({ key, seconds })
    return 'OK'
  }

  async setex(): Promise<'OK'> {
    return 'OK'
  }

  async del(): Promise<number> {
    return 0
  }

  async ttl(): Promise<number> {
    return -2
  }

  async pttl(): Promise<number> {
    return -2
  }

  async eval(): Promise<unknown> {
    return null
  }
}

describe('RedisOtpStorage.tryAcquireCooldown with a fractional cooldown', () => {
  it.each([
    [0.5, 1],
    [1.5, 2],
    [59.2, 60],
    [60, 60],
    [Number.MIN_VALUE, 1]
  ])('should send %p seconds to Redis as %p', async (given, sent) => {
    const redis = new StrictExRedis()
    const storage = new RedisOtpStorage({ redisClient: redis })

    await expect(storage.tryAcquireCooldown('t', 'r@x.com', 'mfa_oob', given)).resolves.toBe(true)

    expect(redis.sets.map((entry) => entry.seconds)).toEqual([sent])
  })

  it.each([0, -0.5, -1])('should keep a cooldown of %p as no lock', async (given) => {
    const redis = new StrictExRedis()
    const storage = new RedisOtpStorage({ redisClient: redis })

    await expect(storage.tryAcquireCooldown('t', 'r@x.com', 'mfa_oob', given)).resolves.toBe(true)

    expect(redis.sets).toEqual([])
  })
})

// The family: every cooldown the validator lets through is one the Redis lock can hold, so the two
// cannot drift apart again.
describe('a cooldown the options accept', () => {
  const LIMIT = Math.floor(Number.MAX_SAFE_INTEGER / 1000)

  it.each([0.001, 0.5, 1, 1.5, 59.2, 3600.25, LIMIT])(
    'should reach a strict-EX Redis double as a lock when %p is configured',
    async (seconds) => {
      const otp = { storage: {} as IOtpStorage, resendCooldownSeconds: seconds }
      expect(() => validateOptions({ otp })).not.toThrow()
      const redis = new StrictExRedis()
      const storage = new RedisOtpStorage({ redisClient: redis })

      await expect(storage.tryAcquireCooldown('t', 'r@x.com', 'mfa_oob', seconds)).resolves.toBe(
        true
      )
    }
  )
})
