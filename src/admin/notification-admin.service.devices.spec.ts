/**
 * @fileoverview The device counts and the device registry section of the configuration, on a real
 * module: a count is a number and nothing else, it is `null` while the registry is not
 * configured, and a store that fails or is late answers a refusal that names the store.
 * @layer admin
 */

import { Test } from '@nestjs/testing'

import {
  BymaxNotificationModule,
  InMemoryNotificationLogRepository,
  InMemoryPushDeviceStore,
  NotificationException
} from '@bymax-one/nest-notification'
import type { IPushDeviceStore, IPushProvider } from '@bymax-one/nest-notification'

import { BymaxNotificationAdminModule } from './bymax-notification-admin.module'
import { NotificationAdminService } from './notification-admin.service'

const SECRET = 'k'.repeat(32)
const TOKEN = 'planted-token-0123456789abcdef'

const provider: IPushProvider = {
  name: 'fake',
  isConfigured: () => true,
  send: async () => ({ results: [] }),
  fetchReceipts: async () => []
}

const device = (tenantId: string, userId: string, token: string) => ({
  tenantId,
  userId,
  token,
  platform: 'android' as const,
  label: 'Phone',
  registeredAt: 1,
  lastSeenAt: 2
})

async function build(store: IPushDeviceStore | null, timeoutMs?: number) {
  const moduleRef = await Test.createTestingModule({
    imports: [
      BymaxNotificationModule.forRoot({
        push: {
          provider,
          ...(store === null ? {} : { devices: { store, idSecret: SECRET, maxDevicesPerUser: 7 } })
        },
        audit: { repository: new InMemoryNotificationLogRepository() }
      }),
      BymaxNotificationAdminModule.forRoot(timeoutMs === undefined ? {} : { timeoutMs })
    ]
  }).compile()
  return moduleRef.get(NotificationAdminService)
}

const detailsOf = (error: NotificationException): unknown =>
  (error.getResponse() as { error: { details: unknown } }).error.details

async function refusal(attempt: Promise<unknown>): Promise<NotificationException> {
  try {
    await attempt
  } catch (error) {
    expect(error).toBeInstanceOf(NotificationException)
    return error as NotificationException
  }
  throw new Error('no refusal')
}

describe('NotificationAdminService device counts', () => {
  it('should count one tenant, and every tenant for the platform', async () => {
    const store = new InMemoryPushDeviceStore()
    const service = await build(store)
    await store.upsert(device('acme', 'u1', `${TOKEN}-1`), 7)
    await store.upsert(device('acme', 'u2', `${TOKEN}-2`), 7)
    await store.upsert(device('beta', 'u1', `${TOKEN}-3`), 7)

    expect(await service.getPushDeviceCounts({ tenantId: 'acme' })).toEqual({ devices: 2 })
    expect(await service.getPushDeviceCounts({ tenantId: 'beta' })).toEqual({ devices: 1 })
    expect(await service.getPushDeviceCounts({ tenantId: 'none' })).toEqual({ devices: 0 })
    expect(await service.getPushDeviceCountsPlatform()).toEqual({ devices: 3 })
  })

  it('should answer null while the device registry is not configured', async () => {
    const service = await build(null)

    expect(await service.getPushDeviceCounts({ tenantId: 'acme' })).toBeNull()
    expect(await service.getPushDeviceCountsPlatform()).toBeNull()
  })

  it('should carry nothing but the count, never a token', async () => {
    const store = new InMemoryPushDeviceStore()
    const service = await build(store)
    await store.upsert(device('acme', 'u1', TOKEN), 7)

    const text = JSON.stringify([
      await service.getPushDeviceCounts({ tenantId: 'acme' }),
      await service.getPushDeviceCountsPlatform(),
      await service.describeConfig()
    ])

    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain(SECRET)
  })

  it.each([undefined, null, '', 7, {}, 'a'.repeat(129)])(
    'should refuse the tenant id %p, as a rejected promise',
    async (tenantId) => {
      const service = await build(new InMemoryPushDeviceStore())

      const error = await refusal(service.getPushDeviceCounts({ tenantId } as never))

      expect(error.code).toBe('notification.invalid_query')
    }
  )

  it('should refuse a tenant id before it looks at the registry', async () => {
    const service = await build(null)

    await refusal(service.getPushDeviceCounts({ tenantId: '' }))
  })

  it('should name the registry in the refusal when the store fails', async () => {
    const store = Object.assign(new InMemoryPushDeviceStore(), {
      countByTenant: async (): Promise<number> => {
        throw new Error('down')
      },
      countAll: async (): Promise<number> => {
        throw new Error('down')
      }
    })
    const service = await build(store)

    const tenant = await refusal(service.getPushDeviceCounts({ tenantId: 'acme' }))
    const platform = await refusal(service.getPushDeviceCountsPlatform())

    expect(tenant.code).toBe('notification.push_device_store_unavailable')
    expect(platform.code).toBe('notification.push_device_store_unavailable')
  })

  it('should answer store_unavailable naming the registry when the store is late', async () => {
    const store = Object.assign(new InMemoryPushDeviceStore(), {
      countByTenant: (): Promise<number> => new Promise<number>(() => undefined),
      countAll: (): Promise<number> => new Promise<number>(() => undefined)
    })
    const service = await build(store, 50)

    for (const attempt of [
      () => service.getPushDeviceCounts({ tenantId: 'acme' }),
      () => service.getPushDeviceCountsPlatform()
    ]) {
      const error = await refusal(attempt())
      expect(error.code).toBe('notification.store_unavailable')
      expect(detailsOf(error)).toEqual({ reason: 'timeout', store: 'push_device_store' })
    }
  })

  it('should describe the registry in the configuration, without the secret', async () => {
    const configured = await (await build(new InMemoryPushDeviceStore())).describeConfig()
    const absent = await (await build(null)).describeConfig()

    expect(configured.push.devices).toEqual({ isConfigured: true, maxDevicesPerUser: 7 })
    expect(absent.push.devices).toEqual({ isConfigured: false, maxDevicesPerUser: null })
    expect(JSON.stringify(configured)).not.toContain(SECRET)
  })
})
