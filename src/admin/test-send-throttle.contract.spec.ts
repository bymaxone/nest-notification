/**
 * @fileoverview Runs one executable contract against both bundled `ITestSendThrottle`
 * implementations: the slot is taken once, handed back only to the one that holds it, and lapses
 * with its time. The Redis one runs against a fake that interprets exactly the two commands it
 * sends, so a bare `DEL` or a changed script fails a row.
 * @layer admin
 */

import type { RedisLike } from '@bymax-one/nest-notification'

import { InMemoryTestSendThrottle } from './in-memory-test-send-throttle'
import { RedisTestSendThrottle, RELEASE_SCRIPT, REMAINING_SCRIPT } from './redis-test-send-throttle'
import type { ITestSendThrottle } from './test-send-throttle'

/** A Redis that knows `SET NX EX`, the release script, and a clock it is told. */
class FakeRedis implements RedisLike {
  readonly calls: string[] = []
  private readonly held = new Map<string, { value: string; expiresAt: number }>()

  constructor(private readonly clock: { now: number }) {}

  private live(key: string): { value: string; expiresAt: number } | undefined {
    const slot = this.held.get(key)
    return slot !== undefined && slot.expiresAt > this.clock.now ? slot : undefined
  }

  set(
    key: string,
    value: string,
    expiry: 'EX',
    seconds: number,
    condition: 'NX'
  ): Promise<'OK' | null>
  set(key: string, value: string, keepTtl: 'KEEPTTL', condition: 'XX'): Promise<'OK' | null>
  async set(
    key: string,
    value: string,
    _mode: 'EX' | 'KEEPTTL',
    secondsOrCondition: number | 'XX',
    _condition?: 'NX'
  ): Promise<'OK' | null> {
    this.calls.push('set')
    if (typeof secondsOrCondition !== 'number') {
      throw new Error('unexpected command')
    }
    if (this.live(key) !== undefined) {
      return null
    }
    this.held.set(key, { value, expiresAt: this.clock.now + secondsOrCondition * 1000 })
    return 'OK'
  }

  async eval(script: string, _numKeys: number, ...args: Array<string | number>): Promise<unknown> {
    this.calls.push('eval')
    if (script === REMAINING_SCRIPT) {
      const [slotKey] = args
      const slot = typeof slotKey === 'string' ? this.live(slotKey) : undefined
      return slot === undefined ? -2 : slot.expiresAt - this.clock.now
    }
    if (script !== RELEASE_SCRIPT) {
      throw new Error('unexpected script')
    }
    const [key, token] = args
    if (typeof key === 'string' && this.live(key)?.value === token) {
      this.held.delete(key)
      return 1
    }
    return 0
  }

  async del(): Promise<number> {
    this.calls.push('del')
    return 1
  }

  async get(): Promise<string | null> {
    return null
  }

  async setex(): Promise<'OK'> {
    return 'OK'
  }

  async ttl(): Promise<number> {
    return -2
  }

  async pttl(): Promise<number> {
    return -2
  }
}

const makers: ReadonlyArray<
  [string, (clock: { now: number }) => { throttle: ITestSendThrottle; calls?: string[] }]
> = [
  [
    'InMemoryTestSendThrottle',
    (clock) => ({ throttle: new InMemoryTestSendThrottle({ now: () => clock.now }) })
  ],
  [
    'RedisTestSendThrottle',
    (clock) => {
      const redis = new FakeRedis(clock)
      return { throttle: new RedisTestSendThrottle(redis), calls: redis.calls }
    }
  ]
]

describe.each(makers)('%s', (_name, make) => {
  let clock: { now: number }
  let throttle: ITestSendThrottle
  let calls: string[] | undefined

  beforeEach(() => {
    clock = { now: 1_000_000 }
    ;({ throttle, calls } = make(clock))
  })

  it('should hand a token to the first caller and nothing to the second', async () => {
    const first = await throttle.tryAcquire('k', 60)
    const second = await throttle.tryAcquire('k', 60)

    expect(typeof first).toBe('string')
    expect((first ?? '').length).toBeGreaterThanOrEqual(32)
    expect(second).toBeNull()
  })

  it('should keep two keys apart', async () => {
    await throttle.tryAcquire('a', 60)

    expect(await throttle.tryAcquire('b', 60)).not.toBeNull()
  })

  it('should hand the slot over again once the ttl has passed', async () => {
    await throttle.tryAcquire('k', 60)
    clock.now += 59_999
    expect(await throttle.tryAcquire('k', 60)).toBeNull()
    clock.now += 1

    expect(await throttle.tryAcquire('k', 60)).not.toBeNull()
  })

  it('should say how many whole seconds a held slot has left, rounded up', async () => {
    await throttle.tryAcquire('k', 60)
    expect(await throttle.remainingSeconds?.('k')).toBe(60)
    clock.now += 10_000
    expect(await throttle.remainingSeconds?.('k')).toBe(50)
    clock.now += 49_001
    expect(await throttle.remainingSeconds?.('k')).toBe(1)
  })

  it('should say nothing is left for a slot that is free or has lapsed', async () => {
    expect(await throttle.remainingSeconds?.('k')).toBeNull()
    await throttle.tryAcquire('k', 60)
    clock.now += 60_000

    expect(await throttle.remainingSeconds?.('k')).toBeNull()
  })

  it('should free the slot for the holder of the token', async () => {
    const token = (await throttle.tryAcquire('k', 60)) as string

    await throttle.release('k', token)

    expect(await throttle.tryAcquire('k', 60)).not.toBeNull()
  })

  it('should leave the slot held when another token is offered', async () => {
    await throttle.tryAcquire('k', 60)

    await throttle.release('k', 'not-the-token')

    expect(await throttle.tryAcquire('k', 60)).toBeNull()
  })

  it('should not free the slot of a later holder when an earlier token is offered', async () => {
    const early = (await throttle.tryAcquire('k', 60)) as string
    clock.now += 60_000
    const later = await throttle.tryAcquire('k', 60)

    await throttle.release('k', early)

    expect(later).not.toBeNull()
    expect(later).not.toBe(early)
    expect(await throttle.tryAcquire('k', 60)).toBeNull()
  })

  it('should hand a different token to each holder', async () => {
    const one = await throttle.tryAcquire('a', 60)
    const two = await throttle.tryAcquire('b', 60)

    expect(one).not.toBe(two)
  })

  it('should never release with a bare delete', async () => {
    const token = (await throttle.tryAcquire('k', 60)) as string
    await throttle.release('k', token)

    expect(calls ?? []).not.toContain('del')
  })
})

describe('RedisTestSendThrottle commands', () => {
  it('should send SET key token EX ttl NX, and the release script with the key and token', async () => {
    const redis = new FakeRedis({ now: 0 })
    const set = jest.spyOn(redis, 'set')
    const evaluate = jest.spyOn(redis, 'eval')
    const throttle = new RedisTestSendThrottle(redis)

    const token = (await throttle.tryAcquire('slot', 30)) as string
    await throttle.release('slot', token)

    expect(set).toHaveBeenCalledWith('slot', token, 'EX', 30, 'NX')
    expect(evaluate).toHaveBeenCalledWith(RELEASE_SCRIPT, 1, 'slot', token)
  })

  it('should compare the stored value to the token before it deletes', () => {
    expect(RELEASE_SCRIPT).toBe(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end"
    )
  })
})

describe('REMAINING_SCRIPT', () => {
  it('should read the milliseconds a key has left and change nothing', () => {
    expect(REMAINING_SCRIPT).toBe("return redis.call('pttl', KEYS[1])")
  })
})

describe('InMemoryTestSendThrottle bounds', () => {
  it('should drop lapsed entries on access, so the map does not grow with dead slots', async () => {
    const clock = { now: 0 }
    const throttle = new InMemoryTestSendThrottle({ now: () => clock.now, maxEntries: 2 })
    await throttle.tryAcquire('a', 10)
    await throttle.tryAcquire('b', 10)
    clock.now += 10_000

    expect(await throttle.tryAcquire('c', 10)).not.toBeNull()
    expect(await throttle.tryAcquire('d', 10)).not.toBeNull()
  })

  it('should refuse a new key when it is full of live slots, never evict one', async () => {
    const throttle = new InMemoryTestSendThrottle({ now: () => 0, maxEntries: 2 })
    await throttle.tryAcquire('a', 10)
    await throttle.tryAcquire('b', 10)

    await expect(throttle.tryAcquire('c', 10)).rejects.toThrow('full')
    expect(await throttle.tryAcquire('a', 10)).toBeNull()
  })

  it('should say no more than the bound in the refusal, never a key', async () => {
    const throttle = new InMemoryTestSendThrottle({ now: () => 0, maxEntries: 1 })
    await throttle.tryAcquire('secret-key', 10)

    await expect(throttle.tryAcquire('other-key', 10)).rejects.not.toThrow(/key/)
  })

  it('should refuse a bound that is not a positive integer', () => {
    expect(() => new InMemoryTestSendThrottle({ maxEntries: 0 })).toThrow('maxEntries')
    expect(() => new InMemoryTestSendThrottle({ maxEntries: 1.5 })).toThrow('maxEntries')
  })

  it('should use the wall clock when none is given', async () => {
    const throttle = new InMemoryTestSendThrottle()

    expect(await throttle.tryAcquire('k', 60)).not.toBeNull()
    expect(await throttle.tryAcquire('k', 60)).toBeNull()
  })
})

describe('testSendKey', () => {
  const { testSendKey, TEST_SEND_KEY_PREFIX } =
    jest.requireActual<typeof import('./test-send-throttle')>('./test-send-throttle')
  const { createHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto')
  const sha = (value: string): string => createHash('sha256').update(value).digest('hex')

  it('should be the prefix and sha256(sha256(tenant):sha256(actor))', () => {
    expect(testSendKey('acme', 'admin_1')).toBe(
      `bymax-notification:test-send:${sha(`${sha('acme')}:${sha('admin_1')}`)}`
    )
    expect(TEST_SEND_KEY_PREFIX).toBe('bymax-notification:test-send:')
  })

  it('should not make one key of two pairs that join to the same text', () => {
    expect(testSendKey('a:b', 'c')).not.toBe(testSendKey('a', 'b:c'))
  })

  it('should differ with either part', () => {
    expect(testSendKey('acme', 'x')).not.toBe(testSendKey('globex', 'x'))
    expect(testSendKey('acme', 'x')).not.toBe(testSendKey('acme', 'y'))
  })
})
