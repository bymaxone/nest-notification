/**
 * @fileoverview What both device stores refuse to write, and that the refusal quotes nothing.
 * @layer test
 */

import { inspect } from 'node:util'

import type { NotificationException } from '../errors/notification-exception'
import type { PushDevice } from '../interfaces/push-device-store.interface'

import { InMemoryPushDeviceStore } from './in-memory-push-device.store'
import { RedisPushDeviceStore } from './redis-push-device.store'
import { MAX_REMOVE_MANY_TOKENS } from './push-device-write'

const TOKEN = 'planted-token-0123456789abcdef'
const PLANTED = 'PLANTED'
const base: PushDevice = {
  tenantId: 't',
  userId: 'u',
  token: TOKEN,
  platform: 'ios',
  registeredAt: 1,
  lastSeenAt: 2
}

/** A client that fails the test if a write reaches it. */
const untouched = {
  eval: async () => {
    throw new Error('the store reached Redis')
  },
  get: async () => null,
  set: async () => 'OK',
  del: async () => 0
} as never

const stores = [
  ['InMemoryPushDeviceStore', () => new InMemoryPushDeviceStore()],
  ['RedisPushDeviceStore', () => new RedisPushDeviceStore({ redisClient: untouched })]
] as const

const refusal = async (call: () => Promise<unknown>): Promise<NotificationException> => {
  try {
    await call()
  } catch (error) {
    return error as NotificationException
  }
  throw new Error('expected a refusal')
}

describe.each(stores)('%s write path', (_name, make) => {
  const cases: Array<[string, Partial<PushDevice>, number]> = [
    ['a token over 256 characters', { token: `${PLANTED}${'a'.repeat(250)}` }, 3],
    ['a token with a control character', { token: `${PLANTED}abcdefghi\u0007` }, 3],
    ['a non-finite registeredAt', { registeredAt: Number.NaN }, 3],
    ['a non-finite lastSeenAt', { lastSeenAt: Number.POSITIVE_INFINITY }, 3],
    ['a label over 64 characters', { label: `${PLANTED}${'x'.repeat(58)}` }, 3],
    ['an ill-formed label', { label: `${PLANTED}\ud800` }, 3],
    ['a bound of 0', {}, 0],
    ['a fractional bound', {}, 1.5],
    ['a bound over the ceiling', {}, 101]
  ]

  it.each(cases)('should refuse %s before it writes', async (_case, change, maxDevices) => {
    const error = await refusal(() => make().upsert({ ...base, ...change }, maxDevices))
    expect(error.code).toBe('notification.invalid_scope_identifier')
    const shown = inspect([error.message, error.getResponse()])
    expect(shown).not.toContain(TOKEN)
    expect(shown).not.toContain(PLANTED)
  })

  it('should refuse more than the batch cap of tokens for removeMany', async () => {
    const tokens = Array.from(
      { length: MAX_REMOVE_MANY_TOKENS + 1 },
      (_, i) => `${PLANTED}-${String(i)}`
    )
    const error = await refusal(() => make().removeMany('t', tokens))
    expect(error.code).toBe('notification.invalid_scope_identifier')
    expect(inspect([error.message, error.getResponse()])).not.toContain(PLANTED)
  })
})

describe('InMemoryPushDeviceStore write path', () => {
  it('should accept a token of exactly 256 characters and a bound of 100', async () => {
    const store = new InMemoryPushDeviceStore()
    await expect(
      store.upsert({ ...base, token: 'a'.repeat(256), label: 'x'.repeat(64) }, 100)
    ).resolves.toEqual({ isNew: true })
  })

  it('should take exactly the cap of tokens for removeMany', async () => {
    const tokens = Array.from({ length: MAX_REMOVE_MANY_TOKENS }, (_, i) => `token-${String(i)}`)
    await expect(new InMemoryPushDeviceStore().removeMany('t', tokens)).resolves.toBe(0)
  })
})
