/**
 * @fileoverview The Redis throttle's time-left read: which key it asks about, what it makes of
 * each reply, and that a reply that is no time left never reaches the caller as one.
 * @layer admin
 */

import { REMAINING_SCRIPT, RedisTestSendThrottle } from './redis-test-send-throttle'

/** A client that records every call and answers `eval` with what the test sets. */
function client(reply: unknown): {
  set: jest.Mock
  eval: jest.Mock
} {
  return { set: jest.fn().mockResolvedValue('OK'), eval: jest.fn().mockResolvedValue(reply) }
}

describe('RedisTestSendThrottle.remainingSeconds', () => {
  it('should ask pttl about the very key it took the slot under', async () => {
    const redis = client(5000)
    const throttle = new RedisTestSendThrottle(redis as never)

    await throttle.tryAcquire('{t1}:slot', 60)
    await throttle.remainingSeconds('{t1}:slot')

    expect(redis.set.mock.calls[0]?.[0]).toBe('{t1}:slot')
    expect(redis.eval).toHaveBeenCalledWith(REMAINING_SCRIPT, 1, '{t1}:slot')
  })

  it.each([
    [1, 1],
    [999, 1],
    [1000, 1],
    [1001, 2],
    [59_500, 60]
  ])('should round %i ms up to %i whole seconds', async (milliseconds, seconds) => {
    const throttle = new RedisTestSendThrottle(client(milliseconds) as never)

    expect(await throttle.remainingSeconds('k')).toBe(seconds)
  })

  it.each([
    ['no key', -2],
    ['no expiry', -1],
    ['zero', 0],
    ['text', '5'],
    ['nothing', null],
    ['not a number', Number.NaN]
  ])('should answer null for a reply of %s', async (_name, reply) => {
    const throttle = new RedisTestSendThrottle(client(reply) as never)

    expect(await throttle.remainingSeconds('k')).toBeNull()
  })
})
