/**
 * @fileoverview The two reference device stores: the port contract, and what each does beyond it.
 * @layer test
 */

import type { PushDevice } from '../interfaces/push-device-store.interface'
import { pushDeviceStoreContract } from '../../testing/push-device-store-contract'
import { sha256Hex } from '../utils/captured-crypto'

import { PushRedisDouble } from './__tests__/push-redis.double'
import { InMemoryPushDeviceStore } from './in-memory-push-device.store'
import { RedisPushDeviceStore } from './redis-push-device.store'

const device = (token: string, change: Partial<PushDevice> = {}): PushDevice => ({
  tenantId: 't',
  userId: 'u',
  token,
  platform: 'ios',
  registeredAt: 1,
  lastSeenAt: 1,
  ...change
})

const onDouble = (redis = new PushRedisDouble(), namespace?: string): RedisPushDeviceStore =>
  new RedisPushDeviceStore({
    redisClient: redis,
    ...(namespace === undefined ? {} : { namespace })
  })

/** Answers each integer as a string, as an ioredis client built with `stringNumbers` does. */
class StringNumbersDouble extends PushRedisDouble {
  override async eval(script: string, numKeys: number, ...rest: Array<string | number>) {
    const written = (reply: unknown): unknown => {
      if (Array.isArray(reply)) return reply.map(written)
      return typeof reply === 'number' ? String(reply) : reply
    }
    return written(await super.eval(script, numKeys, ...rest))
  }
}

describe('RedisPushDeviceStore over a client that answers integers as strings', () => {
  for (const { name, run } of pushDeviceStoreContract(() => onDouble(new StringNumbersDouble()))) {
    it(name, run)
  }
})

describe('RedisPushDeviceStore over the double', () => {
  for (const { name, run } of pushDeviceStoreContract(() => onDouble())) {
    it(name, run)
  }

  // A cluster needs every key of one script in one slot: the tenant digest is the hash tag.
  it('should keep every key of a tenant in one slot and name no id or token in a key', async () => {
    const redis = new PushRedisDouble()

    await onDouble(redis, 'app').upsert(device('secret-token'), 10)

    const base = `app:push:{${sha256Hex('t')}}`
    const mine = `${base}:user:${sha256Hex('u')}`
    expect(redis.calls[0]?.keys).toEqual([
      `${base}:owners`,
      `${base}:bodies`,
      `${base}:registered`,
      mine,
      mine
    ])
    expect(redis.calls[1]?.keys).toEqual(['app:push-devices'])
    expect(redis.calls[1]?.args).toEqual([sha256Hex('t'), '1'])
  })

  // The default namespace is the one every store of the library shares.
  it('should use the notification namespace when none is given', async () => {
    const redis = new PushRedisDouble()

    await onDouble(redis).countByTenant('t')

    expect(redis.calls[0]?.keys).toEqual([`notification:push:{${sha256Hex('t')}}:owners`])
  })

  // A client holds its password; a serialized store must not carry it.
  it('should not serialize the client', () => {
    expect(JSON.stringify(onDouble())).toBe('{"name":"redis","namespace":"notification"}')
  })

  // A tenant with no device leaves no field behind in the platform total.
  it('should drop an emptied tenant from the platform total', async () => {
    const redis = new PushRedisDouble()
    const store = onDouble(redis)
    await store.upsert(device('a'), 10)

    await store.remove('t', 'u', 'a')

    expect(redis.hash('notification:push-devices').size).toBe(0)
    await expect(store.countAll()).resolves.toBe(0)
  })

  // A removal that reached only some keys would leave a device half stored.
  it('should leave no key of a removed token behind', async () => {
    const redis = new PushRedisDouble()
    const store = onDouble(redis)
    await store.upsert(device('a'), 10)
    await store.upsert(device('b'), 10)

    await store.remove('t', 'u', 'a')
    await store.removeMany('t', ['b'])

    for (const held of [...redis.hashes.values(), ...redis.sets.values()]) {
      expect(held.size).toBe(0)
    }
  })

  // No user id is blank, so a prune that knows no owner cannot name one by chance.
  it('should expect no owner when it first removes a token it was only given', async () => {
    const redis = new PushRedisDouble()

    await onDouble(redis).removeMany('t', ['a'])

    expect(redis.calls[0]?.args).toEqual(['a', ''])
  })

  // The device is stored before the total is written, so losing the total does not fail the call.
  it('should succeed when the platform total cannot be written', async () => {
    const redis = new PushRedisDouble()
    const evaluate = redis.eval.bind(redis)
    jest.spyOn(redis, 'eval').mockImplementation((script, numKeys, ...args) => {
      return args[0] === 'notification:push-devices'
        ? Promise.reject(new Error('down'))
        : evaluate(script, numKeys, ...args)
    })

    await expect(onDouble(redis).upsert(device('a'), 10)).resolves.toEqual({ isNew: true })
  })

  // Each retry names the owner the script answered; a token that never settles is an error.
  it('should give up on a token that keeps changing owner', async () => {
    let asked = 0
    const store = new RedisPushDeviceStore({
      redisClient: { eval: async () => [-1, `user-${String((asked += 1))}`] }
    })

    await expect(store.upsert(device('a'), 10)).rejects.toThrow('A push token kept changing owner')
    expect(asked).toBe(32)
  })

  // The parser's own message quotes what it read.
  it('should not quote a stored device it cannot parse', async () => {
    const redis = new PushRedisDouble()
    const store = onDouble(redis)
    await store.upsert(device('a'), 10)
    redis.hash(`notification:push:{${sha256Hex('t')}}:bodies`).set('a', 'planted-data')

    const failure = await store.listByUser('t', 'u').catch((error: unknown) => error)

    expect(failure).toEqual(new SyntaxError('A stored push device is not valid JSON'))
    expect(String(failure)).not.toContain('planted-data')
  })
})

describe.each([
  ['InMemoryPushDeviceStore', () => new InMemoryPushDeviceStore()],
  ['RedisPushDeviceStore', () => onDouble()]
])('%s scope', (_name, make) => {
  // A blank id would address a scope no caller meant; the refusal names the store and the id.
  it('should refuse a blank tenantId or userId, naming itself and the id', async () => {
    const store = make()
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['tenantId', () => store.upsert(device('a', { tenantId: ' ' }), 1)],
      ['userId', () => store.upsert(device('a', { userId: '' }), 1)],
      ['tenantId', () => store.remove(' ', 'u', 'a')],
      ['userId', () => store.remove('t', '', 'a')],
      ['tenantId', () => store.removeMany('', ['a'])],
      ['tenantId', () => store.listByUser('', 'u')],
      ['userId', () => store.listByUser('t', '')],
      ['userId', () => store.countByUser('t', '')],
      ['tenantId', () => store.countByTenant('')]
    ]

    for (const [parameter, call] of calls) {
      await expect(call()).rejects.toMatchObject({
        status: 400,
        response: { error: { details: { boundary: _name, parameter } } }
      })
    }
  })
})

describe('InMemoryPushDeviceStore', () => {
  // What a caller changes after the call, or on an answer, is not what is stored.
  it('should copy what it takes and what it answers', async () => {
    const store = new InMemoryPushDeviceStore()
    const given = device('a', { label: 'Phone' })
    await store.upsert(given, 10)
    given.label = 'changed'
    const [answered] = await store.listByUser('t', 'u')
    ;(answered as PushDevice).label = 'changed'

    await expect(store.listByUser('t', 'u')).resolves.toMatchObject([{ label: 'Phone' }])
  })

  // Removing from a tenant nothing was stored for is not an error.
  it('should remove nothing from an unknown tenant', async () => {
    await expect(new InMemoryPushDeviceStore().removeMany('t', ['a'])).resolves.toBe(0)
  })
})
