/**
 * @fileoverview `PushDeviceService`: reads of the registry, and that no answer carries a token.
 * @layer test
 */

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
  it('should hold no store under forRootAsync without the section', async () => {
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
  it('should report a store that rejects, with its cause and without logging', async () => {
    const cause = new Error('connection lost')
    const store = Object.assign(new InMemoryPushDeviceStore(), {
      listByUser: async () => Promise.reject(cause)
    })
    const service = await boot(withDevices(store))
    const logged = ['log', 'warn', 'error', 'debug'].map((level) =>
      jest.spyOn(Logger.prototype, level as 'log').mockImplementation(() => undefined)
    )

    const failure = await service.listForUser(scope).catch((error: unknown) => error)

    expect(failure).toMatchObject({
      response: { error: { details: { providerName: 'memory' } } },
      cause
    })
    for (const spy of logged) {
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    }
  })
})
