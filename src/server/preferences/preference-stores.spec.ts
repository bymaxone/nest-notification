/**
 * @fileoverview The bundled preference stores against the public store contract, and the version
 * rules only their own internals can show.
 * @layer test
 */

import { notificationPreferenceStoreContract } from '../../testing/preference-store-contract'
import type { NotificationException } from '../errors/notification-exception'
import { RedisDouble } from './__tests__/preference-redis.double'
import { InMemoryNotificationPreferenceStore } from './in-memory-preference.store'
import { RedisNotificationPreferenceStore } from './redis-preference.store'

const VALUE = { overrides: { 'order.shipped': { email: false } }, updatedAt: 1 }

afterEach(() => {
  jest.useRealTimers()
})

describe.each([
  ['InMemoryNotificationPreferenceStore', () => new InMemoryNotificationPreferenceStore()],
  [
    'RedisNotificationPreferenceStore',
    () => new RedisNotificationPreferenceStore({ redisClient: new RedisDouble() })
  ]
])('%s scope refusal', (boundary, make) => {
  it('names itself and the parameter that identifies nobody', async () => {
    const refusal = await make()
      .get('t', ' ')
      .then(
        () => null,
        (reason: NotificationException) => reason.getResponse()
      )

    expect(refusal).toMatchObject({ error: { details: { boundary, parameter: 'userId' } } })
  })
})

describe('InMemoryNotificationPreferenceStore', () => {
  for (const { name, run } of notificationPreferenceStoreContract(
    () => new InMemoryNotificationPreferenceStore()
  )) {
    it(name, run)
  }

  // The clock does not advance between delete and recreate: the old version must still be refused.
  it('refuses the version of a deleted row when the clock stands still', async () => {
    jest.useFakeTimers({ now: 1_000 })
    const store = new InMemoryNotificationPreferenceStore()
    await store.set('t', 'u', VALUE, null)
    const first = (await store.get('t', 'u'))?.version as number
    expect(first).toBe(1_000_000)
    await store.set('t', 'u', VALUE, first)
    await store.delete('t', 'u')
    await store.set('t', 'u', VALUE, null)

    expect((await store.get('t', 'u'))?.version).toBe(first + 2)
    await expect(store.set('t', 'u', VALUE, first)).resolves.toBe(false)
    await expect(store.set('t', 'u', VALUE, first + 1)).resolves.toBe(false)
  })

  it('keeps its own copy of what it is given and of what it answers', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    const value = { overrides: { a: { email: false } }, updatedAt: 1 }
    await store.set('t', 'u', value, null)
    value.overrides.a.email = true
    const read = await store.get('t', 'u')
    ;(read?.overrides['a'] as { email: boolean }).email = true

    expect((await store.get('t', 'u'))?.overrides).toEqual({ a: { email: false } })
    expect(store.name).toBe('memory')
  })
})

describe('RedisNotificationPreferenceStore', () => {
  for (const { name, run } of notificationPreferenceStoreContract(
    () => new RedisNotificationPreferenceStore({ redisClient: new RedisDouble() })
  )) {
    it(name, run)
  }

  it('keys a row by digests under its namespace, with no identifier in the key', async () => {
    const redis = new RedisDouble()
    const store = new RedisNotificationPreferenceStore({ redisClient: redis, namespace: 'app' })
    await store.set('acme', 'alice', VALUE, null)

    const [key] = [...redis.keys()]
    expect(key).toMatch(/^app:preferences:[0-9a-f]{64}$/)
    expect(store.name).toBe('redis')
  })

  // The double ignores the text of the write, so what reaches `eval` is pinned here.
  it('hands the compare-and-set script to eval', async () => {
    const redis = new RedisDouble()
    const spy = jest.spyOn(redis, 'eval')
    await new RedisNotificationPreferenceStore({ redisClient: redis }).set('t', 'u', VALUE, null)

    expect(spy.mock.calls[0]?.[0]).toContain("redis.call('HSET', KEYS[1]")
  })

  it('hands the conditional delete to eval with the version as text', async () => {
    const redis = new RedisDouble()
    const store = new RedisNotificationPreferenceStore({ redisClient: redis })
    await store.set('t', 'u', VALUE, null)
    const version = (await store.get('t', 'u'))?.version ?? 0
    const spy = jest.spyOn(redis, 'eval')

    await store.deleteIfVersion('t', 'u', version)

    expect(spy.mock.calls[0]?.[0]).toContain("redis.call('DEL', KEYS[1])")
    expect(spy.mock.calls[0]?.slice(2)).toContain(String(version))
  })

  it('removes the row only under the version it holds', async () => {
    const redis = new RedisDouble()
    const store = new RedisNotificationPreferenceStore({ redisClient: redis })
    await store.set('t', 'u', VALUE, null)

    const version = (await store.get('t', 'u'))?.version ?? 0

    expect(await store.deleteIfVersion('t', 'u', version + 1)).toBe(false)
    expect(await store.get('t', 'u')).not.toBeNull()
    expect(await store.deleteIfVersion('t', 'u', version)).toBe(true)
    expect(await store.get('t', 'u')).toBeNull()
  })

  it('uses the notification namespace by default', async () => {
    const redis = new RedisDouble()
    await new RedisNotificationPreferenceStore({ redisClient: redis }).set('t', 'u', VALUE, null)

    expect([...redis.keys()][0]).toMatch(/^notification:preferences:/)
  })

  it.each([
    ['tenantId', '', 'u'],
    ['userId', 't', ' ']
  ])('refuses a blank %s', async (label, tenantId, userId) => {
    const store = new RedisNotificationPreferenceStore({ redisClient: new RedisDouble() })

    await expect(store.get(tenantId, userId)).rejects.toMatchObject({
      code: 'notification.invalid_scope_identifier'
    })
    await expect(store.get(tenantId, userId)).rejects.toThrow(label)
  })

  it.each([
    ['text that is not JSON', 'not json'],
    ['JSON null', 'null']
  ])('rejects a row holding %s', async (_label, data) => {
    const redis = new RedisDouble()
    const store = new RedisNotificationPreferenceStore({ redisClient: redis })
    await store.set('t', 'u', VALUE, null)
    redis.corrupt([...redis.keys()][0] as string, data)

    await expect(store.get('t', 'u')).rejects.toThrow()
  })

  it('does not quote a row that is not JSON when it rejects it', async () => {
    const redis = new RedisDouble()
    const store = new RedisNotificationPreferenceStore({ redisClient: redis })
    await store.set('t', 'u', VALUE, null)
    redis.corrupt([...redis.keys()][0] as string, 'not json')

    await expect(store.get('t', 'u')).rejects.toThrow(
      new SyntaxError('The stored preferences are not valid JSON')
    )
  })

  it('does not show the Redis client to a serializer', () => {
    const store = new RedisNotificationPreferenceStore({ redisClient: new RedisDouble() })

    expect(JSON.stringify(store)).toBe('{"name":"redis","namespace":"notification"}')
  })
})
