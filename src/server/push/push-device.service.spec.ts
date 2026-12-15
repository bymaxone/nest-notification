/**
 * @fileoverview `PushDeviceService`: reads of the registry, and that no answer carries a token.
 * @layer test
 */

import { inspect } from 'node:util'

import { Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { BYMAX_NOTIFICATION_PUSH_DEVICE_STORE } from '../bymax-notification.constants'
import { BymaxNotificationModule } from '../bymax-notification.module'
import type { BymaxNotificationModuleOptions } from '../interfaces/notification-module-options.interface'
import type { IPushDeviceStore, PushDevice } from '../interfaces/push-device-store.interface'
import type { IPushProvider } from '../interfaces/push-provider.interface'

import { InMemoryPushDeviceStore } from './in-memory-push-device.store'
import { PushDeviceService } from './push-device.service'

const SECRET = 'k'.repeat(32)
const provider: IPushProvider = {
  name: 'fake',
  isConfigured: () => true,
  send: async () => ({ results: [] }),
  fetchReceipts: async () => []
}
const TOKEN = 'planted-token-0123456789abcdef'

/** Another channel, for a module without push. */
const email: BymaxNotificationModuleOptions['email'] = {
  provider: { name: 'fake', isConfigured: () => true, send: async () => ({ messageId: 'm' }) },
  defaultFrom: 'noreply@example.com'
}

const withDevices = (store: IPushDeviceStore): BymaxNotificationModuleOptions => ({
  push: {
    provider: provider,
    devices: { store, idSecret: SECRET, maxDevicesPerUser: 5 }
  }
})

const boot = async (options: BymaxNotificationModuleOptions) => {
  const moduleRef = await Test.createTestingModule({
    imports: [BymaxNotificationModule.forRoot(options)]
  }).compile()
  return moduleRef.get(PushDeviceService)
}

const device = (change: Partial<PushDevice> = {}): PushDevice => ({
  tenantId: 't',
  userId: 'u',
  token: TOKEN,
  platform: 'android',
  label: 'Phone',
  registeredAt: 1,
  lastSeenAt: 2,
  ...change
})

/** A store whose reads answer what a test gives. */
const answering = (listed: unknown, counted: unknown = 0): IPushDeviceStore =>
  Object.assign(new InMemoryPushDeviceStore(), {
    listByUser: async () => listed as PushDevice[],
    countByTenant: async () => counted as number,
    countAll: async () => counted as number
  })

const scope = { tenantId: 't', userId: 'u' }

describe('PushDeviceService', () => {
  // The view names a device by id, newest first, and has no token field at all.
  it('should list a user devices without their tokens', async () => {
    const store = new InMemoryPushDeviceStore()
    await store.upsert(device(), 5)
    await store.upsert(device({ token: 'other-token-000000', platform: 'web', lastSeenAt: 9 }), 5)
    const service = await boot(withDevices(store))

    const listed = await service.listForUser(scope)

    expect(listed.map((view) => view.platform)).toEqual(['web', 'android'])
    expect(listed[1]).toStrictEqual({
      deviceId: expect.stringMatching(/^[0-9a-f]{16}$/),
      platform: 'android',
      label: 'Phone',
      registeredAt: 1,
      lastSeenAt: 2
    })
    expect(JSON.stringify(listed)).not.toContain(TOKEN)
  })

  // The listing names one token differently in each tenant.
  it('should not give a token the same deviceId in two tenants', async () => {
    const store = new InMemoryPushDeviceStore()
    await store.upsert(device(), 5)
    await store.upsert(device({ tenantId: 'other' }), 5)
    const service = await boot(withDevices(store))

    const [mine] = await service.listForUser(scope)
    const [theirs] = await service.listForUser({ tenantId: 'other', userId: 'u' })

    expect(theirs?.deviceId).not.toBe(mine?.deviceId)
  })

  // The same token keeps its id across reads.
  it('should name a token by the same deviceId every time', async () => {
    const store = new InMemoryPushDeviceStore()
    await store.upsert(device({ label: undefined as never }), 5)
    const service = await boot(withDevices(store))

    const [first] = await service.listForUser(scope)
    const [second] = await service.listForUser(scope)

    expect(second?.deviceId).toBe(first?.deviceId)
    expect(first).not.toHaveProperty('label')
  })

  // Counts are the store's.
  it('should count a tenant and the platform', async () => {
    const store = new InMemoryPushDeviceStore()
    await store.upsert(device(), 5)
    await store.upsert(device({ tenantId: 'other', token: 'x'.repeat(16) }), 5)
    const service = await boot(withDevices(store))

    await expect(service.count({ tenantId: 't' })).resolves.toEqual({ devices: 1 })
    await expect(service.countPlatform()).resolves.toEqual({ devices: 2 })
  })

  // The description names the store and the bound, and says only that a secret is set.
  it('should describe the registry without its secret', async () => {
    const service = await boot(withDevices(new InMemoryPushDeviceStore()))

    const config = service.describeConfig()

    expect(config).toStrictEqual({
      isConfigured: true,
      store: 'memory',
      maxDevicesPerUser: 5,
      idSecretConfigured: true
    })
    expect(JSON.stringify(config)).not.toContain(SECRET)
  })

  // Registered always, so that a host can ask before it uses it.
  it.each<[string, BymaxNotificationModuleOptions]>([
    ['without push', { email }],
    ['without push.devices', { push: { provider: provider } }]
  ])('should refuse every read %s', async (_case, options) => {
    const service = await boot(options)

    expect(service.describeConfig()).toStrictEqual({
      isConfigured: false,
      store: null,
      maxDevicesPerUser: null,
      idSecretConfigured: false
    })
    const refused = { response: { error: { code: 'notification.push_devices_not_configured' } } }
    await expect(service.listForUser(scope)).rejects.toMatchObject(refused)
    await expect(service.count({ tenantId: 't' })).rejects.toMatchObject(refused)
    await expect(service.countPlatform()).rejects.toMatchObject(refused)
    // Not being configured is said before the input is read.
    await expect(service.count({ tenantId: '' })).rejects.toMatchObject(refused)
  })

  // The async path builds the store from the same option.
  it('should read through a store given as a class to forRootAsync', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          useFactory: () => ({
            push: {
              provider: provider,
              devices: { store: InMemoryPushDeviceStore, idSecret: SECRET }
            }
          })
        })
      ]
    }).compile()

    const service = moduleRef.get(PushDeviceService)

    expect(service.describeConfig().maxDevicesPerUser).toBe(10)
    await expect(service.listForUser(scope)).resolves.toEqual([])
    expect(moduleRef.get(BYMAX_NOTIFICATION_PUSH_DEVICE_STORE)).toBeInstanceOf(
      InMemoryPushDeviceStore
    )
  })

  // Without the section the async token is null, and the service says so.
  it('should report itself not configured under forRootAsync without the section', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxNotificationModule.forRootAsync({ useFactory: () => ({ email }) })]
    }).compile()

    expect(moduleRef.get(PushDeviceService).describeConfig().isConfigured).toBe(false)
  })

  // Ids are bounded as in every store of the library.
  it.each<[string, unknown]>([
    ['no input', undefined],
    ['a blank tenantId', { tenantId: ' ', userId: 'u' }],
    ['a long userId', { tenantId: 't', userId: 'u'.repeat(129) }]
  ])('should refuse %s', async (_case, input) => {
    const service = await boot(withDevices(new InMemoryPushDeviceStore()))

    await expect(service.listForUser(input as never)).rejects.toMatchObject({ status: 400 })
  })

  // Anything the store answers that is not a device of that pair is the store's failure.
  it.each<[string, unknown]>([
    ['not a list', {}],
    ['a list past any bound', Array.from({ length: 101 }, () => device())],
    ['an entry that is not an object', ['x']],
    ['a null entry', [null]],
    ['another tenant', [device({ tenantId: 'other' })]],
    ['another user', [device({ userId: 'other' })]],
    ['a token that is not a string', [device({ token: 5 as never })]],
    ['an unknown platform', [device({ platform: 'tv' as never })]],
    ['a label that is not a string', [device({ label: 5 as never })]],
    ['an instant that is not a number', [device({ registeredAt: '1' as never })]],
    ['an instant that is not finite', [device({ lastSeenAt: Number.NaN })]]
  ])('should refuse a store that answers %s', async (_case, listed) => {
    const service = await boot(withDevices(answering(listed)))

    const failure = await service.listForUser(scope).catch((error: unknown) => error)

    expect(failure).toMatchObject({
      status: 503,
      response: { error: { code: 'notification.push_device_store_unavailable' } }
    })
    expect(JSON.stringify((failure as { getResponse(): unknown }).getResponse())).not.toContain(
      TOKEN
    )
  })

  it.each([-1, 1.5, '3', null])('should refuse a count of %p', async (counted) => {
    const service = await boot(withDevices(answering([], counted)))

    await expect(service.count({ tenantId: 't' })).rejects.toMatchObject({ status: 503 })
    await expect(service.countPlatform()).rejects.toMatchObject({ status: 503 })
  })

  // The failure is answered with the store's name, and nothing is logged.
  it('should report a store that rejects, without its error and without logging', async () => {
    const store = Object.assign(new InMemoryPushDeviceStore(), {
      listByUser: async () => Promise.reject(new Error('connection lost'))
    })
    const service = await boot(withDevices(store))
    const logged = ['log', 'warn', 'error', 'debug'].map((level) =>
      jest.spyOn(Logger.prototype, level as 'log').mockImplementation(() => undefined)
    )

    const failure = await service.listForUser(scope).catch((error: unknown) => error)

    expect(failure).toMatchObject({
      response: { error: { details: { providerName: 'memory' } } }
    })
    expect((failure as Error).cause).toBeUndefined()
    expect(
      `${(failure as Error).message} ${JSON.stringify((failure as { response: unknown }).response)}`
    ).not.toContain('connection lost')
    for (const spy of logged) {
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    }
  })

  // A store's error can quote a token it holds, and a logger that walks causes would print it.
  const leaking = (): never => {
    throw new Error(`Cannot decode device ${TOKEN}`)
  }
  const throwing = (thrown: () => unknown) =>
    withDevices(
      Object.assign(new InMemoryPushDeviceStore(), {
        listByUser: async () => {
          throw thrown()
        }
      })
    )
  const broken = (change: Partial<IPushDeviceStore>) =>
    withDevices(Object.assign(new InMemoryPushDeviceStore(), change))
  const revoked = (): unknown => {
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    return proxy
  }
  type Read = (service: PushDeviceService) => Promise<unknown>
  const list: Read = (s) => s.listForUser(scope)
  const NOT_CONFIGURED = 'notification.push_devices_not_configured'
  const BAD_SCOPE = 'notification.invalid_scope_identifier'
  const DOWN = 'notification.push_device_store_unavailable'

  // Every code the service answers with, by every way a store or a caller can bring it about.
  it.each<[string, string, BymaxNotificationModuleOptions, Read]>([
    [NOT_CONFIGURED, 'a module without devices', { push: { provider } }, list],
    [
      BAD_SCOPE,
      'a token given as a tenant id that is refused',
      broken({}),
      (s) => s.count({ tenantId: `${TOKEN}\u0000` })
    ],
    [
      BAD_SCOPE,
      'a store that changes the realm and then fails',
      broken({
        listByUser: async () => {
          await null
          Object.defineProperty(Object.prototype, 'planted', { configurable: true, value: 1 })
          return leaking()
        }
      }),
      list
    ],
    [DOWN, 'a list that rejects', broken({ listByUser: async () => leaking() }), list],
    [DOWN, 'a list that throws', broken({ listByUser: leaking }), list],
    [DOWN, 'a thrown string', throwing(() => `Cannot decode device ${TOKEN}`), list],
    [DOWN, 'a thrown revoked proxy', throwing(revoked), list],
    [
      DOWN,
      'a thrown proxy whose prototype trap fails',
      throwing(() => new Proxy({}, { getPrototypeOf: leaking })),
      list
    ],
    [
      DOWN,
      'an entry that throws when read',
      broken({
        listByUser: async () => [
          Object.defineProperty({ ...scope }, 'token', { get: leaking }) as never
        ]
      }),
      list
    ],
    [
      DOWN,
      'an answer that carries a token in the wrong place',
      withDevices(answering([{ ...scope, token: TOKEN, platform: TOKEN }])),
      list
    ],
    [
      DOWN,
      'a tenant count',
      broken({ countByTenant: async () => leaking() }),
      (s) => s.count({ tenantId: 't' })
    ],
    [
      DOWN,
      'a platform count',
      broken({ countAll: async () => leaking() }),
      (s) => s.countPlatform()
    ]
  ])('should answer %s without a token for %s', async (code, _case, options, read) => {
    const service = await boot(options)
    const logged = ['log', 'warn', 'error', 'debug'].map((level) =>
      jest.spyOn(Logger.prototype, level as 'log').mockImplementation(() => undefined)
    )

    try {
      const failure = await read(service).catch((error: unknown) => error)

      expect(failure).toMatchObject({ response: { error: { code } } })
      expect(inspect(failure, { depth: null, showHidden: true })).not.toContain(TOKEN)
      expect(logged.flatMap((spy) => spy.mock.calls)).toEqual([])
    } finally {
      delete (Object.prototype as { planted?: number }).planted
      logged.forEach((spy) => spy.mockRestore())
    }
  })

  // The store is host code: a realm it changed is refused, not reported as the store being down.
  it('should refuse to answer after a store that changed the realm', async () => {
    const store = answering([])
    // Changed after an await, so the checks made while the call was starting have passed.
    store.countByTenant = async () => {
      await null
      Object.defineProperty(Object.prototype, 'planted', { configurable: true, value: 1 })
      return 0
    }
    const service = await boot(withDevices(store))

    try {
      await expect(service.count({ tenantId: 't' })).rejects.toMatchObject({
        response: { error: { code: 'notification.invalid_scope_identifier' } }
      })
    } finally {
      delete (Object.prototype as { planted?: number }).planted
    }
  })

  // The refusal names the service and what it refused.
  it.each<[string, unknown, string]>([
    ['a null input', null, 'input'],
    ['an input that is not an object', 'x', 'input'],
    ['no tenantId', { userId: 'u' }, 'tenantId'],
    ['no userId', { tenantId: 't' }, 'userId']
  ])('should name what it refuses in %s', async (_case, input, parameter) => {
    const service = await boot(withDevices(new InMemoryPushDeviceStore()))

    await expect(service.listForUser(input as never)).rejects.toMatchObject({
      status: 400,
      response: { error: { details: { boundary: 'PushDeviceService', parameter } } }
    })
  })

  // A count takes the tenant alone, and refuses it under the same name.
  it('should name a tenantId a count refuses', async () => {
    const service = await boot(withDevices(new InMemoryPushDeviceStore()))

    await expect(service.count({ tenantId: '' })).rejects.toMatchObject({
      response: { error: { details: { boundary: 'PushDeviceService', parameter: 'tenantId' } } }
    })
    await expect(service.count(null as never)).rejects.toMatchObject({
      response: {
        error: { details: { parameter: 'input', reason: 'expected an object' } }
      }
    })
  })

  // The bounds of an answer are inclusive: a full list, every platform and an empty count.
  it('should accept a hundred devices of any platform and a count of zero', async () => {
    const platforms = ['ios', 'android', 'web'] as const
    const listed = Array.from({ length: 100 }, (_, index) =>
      device({ token: `token-${String(index)}`, platform: platforms[index % 3] ?? 'web' })
    )
    const service = await boot(withDevices(answering(listed, 0)))

    await expect(service.listForUser(scope)).resolves.toHaveLength(100)
    await expect(service.count({ tenantId: 't' })).resolves.toEqual({ devices: 0 })
    await expect(service.countPlatform()).resolves.toEqual({ devices: 0 })
  })

  // The cause says the answer was wrong, not that reading it broke.
  it.each<[string, unknown]>([
    ['not a list', {}],
    ['a null entry', [null]],
    ['a string entry', ['x']]
  ])('should refuse %s as an answer that was not asked for', async (_case, listed) => {
    const service = await boot(withDevices(answering(listed)))

    await expect(service.listForUser(scope)).rejects.toMatchObject({
      cause: expect.objectContaining({
        message: 'The push device store answered something that is not what was asked'
      })
    })
  })

  // Either half of the registry missing is no registry.
  it.each<[string, object, IPushDeviceStore | null]>([
    ['a store without the option', {}, new InMemoryPushDeviceStore()],
    [
      'the option without a store',
      { push: { devices: { maxDevicesPerUser: 5, deviceIdOf: () => 'd' } } },
      null
    ]
  ])('should not be configured with %s', async (_case, options, store) => {
    const service = new PushDeviceService(options as never, store, {
      name: 'sink',
      create: async () => undefined
    })

    expect(service.describeConfig()).toMatchObject({ isConfigured: false, store: null })
    await expect(service.countPlatform()).rejects.toMatchObject({
      response: { error: { code: 'notification.push_devices_not_configured' } }
    })
  })
})
