/**
 * @fileoverview `PushDeviceService` writes: registering and unregistering a device, what is
 * audited and when, and that no token reaches an answer, a log line, an entry or an error.
 * @layer test
 */

import { inspect } from 'node:util'

import { Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { BymaxNotificationModule } from '../bymax-notification.module'
import type { NotificationException } from '../errors/notification-exception'
import type { BymaxNotificationModuleOptions } from '../interfaces/notification-module-options.interface'
import type {
  INotificationLogRepository,
  NotificationLogEntry
} from '../interfaces/notification-log-repository.interface'
import type { IPushDeviceStore, PushDevice } from '../interfaces/push-device-store.interface'
import type { IPushProvider } from '../interfaces/push-provider.interface'

import { InMemoryPushDeviceStore } from './in-memory-push-device.store'
import { PushDeviceAudit } from './push-device-audit'
import { PushDeviceService } from './push-device.service'

const SECRET = 'k'.repeat(32)
const TOKEN = 'planted-token-0123456789abcdef'
const OTHER = 'another-token-0123456789abcdef'
const LABEL = 'planted-label-phone'
const provider: IPushProvider = {
  name: 'fake',
  isConfigured: () => true,
  send: async () => ({ results: [] }),
  fetchReceipts: async () => []
}

let entries: NotificationLogEntry[]
let logged: unknown[]

interface Setup {
  store?: IPushDeviceStore
  sink?: INotificationLogRepository | null
  swallowErrors?: boolean
  maxDevicesPerUser?: number
}

const boot = async (setup: Setup = {}) => {
  const store = setup.store ?? new InMemoryPushDeviceStore()
  const sink: INotificationLogRepository = {
    name: 'sink',
    create: async (entry) => {
      entries.push(entry)
    }
  }
  const options: BymaxNotificationModuleOptions = {
    push: {
      provider,
      devices: { store, idSecret: SECRET, maxDevicesPerUser: setup.maxDevicesPerUser ?? 3 }
    },
    ...(setup.sink === null
      ? {}
      : {
          audit: {
            repository: setup.sink ?? sink,
            swallowErrors: setup.swallowErrors ?? true,
            maskRecipient: (value: string) => `masked:${value}`
          }
        })
  }
  const moduleRef = await Test.createTestingModule({
    imports: [BymaxNotificationModule.forRoot(options)]
  }).compile()
  return { service: moduleRef.get(PushDeviceService), store }
}

const failingSink = (
  failOn: (entry: NotificationLogEntry) => boolean
): INotificationLogRepository => ({
  name: 'sink',
  create: async (entry) => {
    if (failOn(entry)) {
      // A sink is never given the token, so its failure cannot quote it.
      throw new Error('database down')
    }
    entries.push(entry)
  }
})

const reg = { tenantId: 't', userId: 'u', token: TOKEN, platform: 'android' as const, label: LABEL }

const everything = (value: unknown): string =>
  `${JSON.stringify(value)}${inspect(value, { depth: 8 })}`

const refusal = async (call: () => Promise<unknown>): Promise<NotificationException> => {
  try {
    await call()
  } catch (error) {
    return error as NotificationException
  }
  throw new Error('expected a refusal')
}

beforeEach(() => {
  entries = []
  logged = []
  for (const level of ['warn', 'error', 'log', 'debug', 'verbose'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
      logged.push(args)
    })
  }
  jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('PushDeviceService.register', () => {
  it('should store the device and answer its id and whether it is new', async () => {
    const { service, store } = await boot()
    const result = await service.register(reg)
    expect(result.isNew).toBe(true)
    expect(result.deviceId).toMatch(/^[0-9a-f]{16}$/)
    expect(await store.listByUser('t', 'u')).toEqual([
      {
        tenantId: 't',
        userId: 'u',
        token: TOKEN,
        platform: 'android',
        label: LABEL,
        registeredAt: 1_700_000_000_000,
        lastSeenAt: 1_700_000_000_000
      }
    ])
    expect(Object.keys(result).sort()).toEqual(['deviceId', 'isNew'])
  })

  it('should answer the id that listForUser names the device by', async () => {
    const { service } = await boot()
    const { deviceId } = await service.register(reg)
    expect((await service.listForUser({ tenantId: 't', userId: 'u' }))[0]?.deviceId).toBe(deviceId)
  })

  it('should answer isNew false and keep registeredAt when the same user registers again', async () => {
    const { service, store } = await boot()
    await service.register(reg)
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_005_000)
    const again = await service.register({ ...reg, label: 'New name' })
    expect(again.isNew).toBe(false)
    expect(await store.listByUser('t', 'u')).toMatchObject([
      { registeredAt: 1_700_000_000_000, lastSeenAt: 1_700_000_005_000, label: 'New name' }
    ])
  })

  it('should move a token to the user who registers it and leave the first with none', async () => {
    const { service, store } = await boot()
    await service.register(reg)
    const second = await service.register({ ...reg, userId: 'v' })
    expect(second.isNew).toBe(true)
    expect(await store.listByUser('t', 'u')).toEqual([])
    expect(await store.listByUser('t', 'v')).toHaveLength(1)
  })

  it('should keep a user at the configured maximum, dropping the least recently seen', async () => {
    const { service, store } = await boot({ maxDevicesPerUser: 2 })
    for (const [index, token] of [TOKEN, OTHER, 'third-token-0123456789abcdef'].entries()) {
      jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000 + index)
      await service.register({ ...reg, token })
    }
    const kept = (await store.listByUser('t', 'u')).map((device) => device.token)
    expect(kept.sort()).toEqual([OTHER, 'third-token-0123456789abcdef'].sort())
  })

  it('should refuse bad input without calling upsert or writing an audit entry', async () => {
    const { service, store } = await boot()
    const upsert = jest.spyOn(store, 'upsert')
    const error = await refusal(() => service.register({ ...reg, token: 'short' }))
    expect(error.code).toBe('notification.push_invalid_device')
    expect(upsert).not.toHaveBeenCalled()
    expect(entries).toEqual([])
  })

  it('should refuse register and unregister without push.devices, and write no entry', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRoot({
          push: { provider },
          audit: { repository: { name: 's', create: async (entry) => void entries.push(entry) } }
        })
      ]
    }).compile()
    const service = moduleRef.get(PushDeviceService)
    expect((await refusal(() => service.register(reg))).code).toBe(
      'notification.push_devices_not_configured'
    )
    expect(
      (await refusal(() => service.unregister({ tenantId: 't', userId: 'u', token: TOKEN }))).code
    ).toBe('notification.push_devices_not_configured')
    expect(entries).toEqual([])
  })
})

describe('PushDeviceService.register audit', () => {
  it('should write requested before the change and succeeded after it', async () => {
    const order: string[] = []
    const store = new InMemoryPushDeviceStore()
    const upsert = store.upsert.bind(store)
    jest.spyOn(store, 'upsert').mockImplementation(async (...args) => {
      order.push('upsert')
      return upsert(...args)
    })
    const sink: INotificationLogRepository = {
      name: 'sink',
      create: async (entry) => {
        order.push(`${entry.outcome}`)
        entries.push(entry)
      }
    }
    const { service } = await boot({ store, sink })
    const { deviceId } = await service.register(reg)
    expect(order).toEqual(['requested', 'upsert', 'succeeded'])
    expect(entries[0]).toMatchObject({
      channel: 'push',
      verb: 'push_device_registered',
      action: 'notification.push_device.registered',
      outcome: 'requested',
      tenantId: 't',
      userId: 'u',
      recipient: 'masked:u',
      providerName: 'memory',
      actor: { id: 'u', tenantId: 't' },
      target: deviceId,
      details: { platform: 'android' }
    })
    expect(entries[1]).toMatchObject({
      outcome: 'succeeded',
      details: { platform: 'android', isNew: true }
    })
  })

  it('should stamp every entry with the time of the write', async () => {
    const { service } = await boot()
    await service.register(reg)
    expect(entries.map((entry) => entry.timestamp)).toEqual([1_700_000_000_000, 1_700_000_000_000])
  })

  it('should give each entry its own details, so a sink that edits one changes no other', async () => {
    const seen: NotificationLogEntry[] = []
    const sink: INotificationLogRepository = {
      name: 'raw',
      create: async (entry) => {
        seen.push({ ...entry, details: { ...entry.details } })
        Object.assign(entry.details ?? {}, { platform: 'edited-by-the-sink' })
      }
    }
    const trail = new PushDeviceAudit(
      sink,
      new Logger('trail'),
      (id) => `m:${id}`,
      () => 's',
      'T'
    )
    const facts = {
      action: 'registered' as const,
      tenantId: 't',
      userId: 'u',
      target: 'd',
      details: { platform: 'android' }
    }
    await trail.requested(facts)
    await trail.settled(facts, 'failed')
    expect(seen.map((entry) => entry.outcome)).toEqual(['requested', 'failed'])
    expect(seen[1]?.details).toEqual({ platform: 'android' })
    expect(facts.details).toEqual({ platform: 'android' })
  })

  it('should refuse with 503 and apply nothing when the requested entry is not written', async () => {
    const { service, store } = await boot({ sink: failingSink(() => true) })
    const error = await refusal(() => service.register(reg))
    expect(error.code).toBe('notification.audit_failed')
    expect(error.getStatus()).toBe(503)
    expect(error.cause).toMatchObject({ message: 'database down' })
    expect(await store.listByUser('t', 'u')).toEqual([])
    expect(Object.keys(error.getResponse() as object)).not.toContain('isApplied')
  })

  it('should refuse on a failed requested entry even when audit.swallowErrors is true', async () => {
    const { service } = await boot({ sink: failingSink(() => true), swallowErrors: true })
    expect((await refusal(() => service.register(reg))).code).toBe('notification.audit_failed')
  })

  it('should keep the change and log only when the succeeded entry is not written', async () => {
    const { service, store } = await boot({
      sink: failingSink((entry) => entry.outcome === 'succeeded')
    })
    await expect(service.register(reg)).resolves.toMatchObject({ isNew: true })
    expect(await store.listByUser('t', 'u')).toHaveLength(1)
    expect(logged.length).toBeGreaterThan(0)
  })

  it('should write failed, and rethrow the store failure, when the store throws', async () => {
    const store = new InMemoryPushDeviceStore()
    jest.spyOn(store, 'upsert').mockRejectedValue(new Error(`connection lost ${TOKEN}`))
    const { service } = await boot({ store })
    const error = await refusal(() => service.register(reg))
    expect(error.code).toBe('notification.push_device_store_unavailable')
    expect(entries.map((entry) => entry.outcome)).toEqual(['requested', 'failed'])
  })

  it('should attempt the failed entry and still throw the store failure when it is lost', async () => {
    const store = new InMemoryPushDeviceStore()
    jest.spyOn(store, 'upsert').mockRejectedValue(new Error('down'))
    const attempted: unknown[] = []
    const { service } = await boot({
      store,
      sink: failingSink((entry) => {
        attempted.push(entry.outcome)
        return entry.outcome === 'failed'
      })
    })
    expect((await refusal(() => service.register(reg))).code).toBe(
      'notification.push_device_store_unavailable'
    )
    expect(attempted).toEqual(['requested', 'failed'])
    expect(entries.map((entry) => entry.outcome)).toEqual(['requested'])
  })

  it('should run unaudited, and succeed, with no audit sink configured', async () => {
    const { service, store } = await boot({ sink: null })
    await expect(service.register(reg)).resolves.toMatchObject({ isNew: true })
    expect(await store.listByUser('t', 'u')).toHaveLength(1)
  })

  it('should work with a sink that ignores the added fields', async () => {
    const seen: Array<Pick<NotificationLogEntry, 'channel' | 'verb' | 'recipient' | 'tenantId'>> =
      []
    const sink: INotificationLogRepository = {
      name: 'old',
      create: async ({ channel, verb, recipient, tenantId }) => {
        seen.push({ channel, verb, recipient, tenantId })
      }
    }
    const { service } = await boot({ sink })
    await service.register(reg)
    expect(seen).toHaveLength(2)
    expect(seen[0]).toEqual({
      channel: 'push',
      verb: 'push_device_registered',
      recipient: 'masked:u',
      tenantId: 't'
    })
  })
})

describe('PushDeviceService.unregister', () => {
  it('should remove a device by token and answer isRemoved true, then false', async () => {
    const { service, store } = await boot()
    await service.register(reg)
    expect(await service.unregister({ tenantId: 't', userId: 'u', token: TOKEN })).toEqual({
      isRemoved: true
    })
    expect(await store.listByUser('t', 'u')).toEqual([])
    expect(await service.unregister({ tenantId: 't', userId: 'u', token: TOKEN })).toEqual({
      isRemoved: false
    })
  })

  it('should remove a device by deviceId', async () => {
    const { service, store } = await boot()
    const { deviceId } = await service.register(reg)
    await service.register({ ...reg, token: OTHER })
    expect(await service.unregister({ tenantId: 't', userId: 'u', deviceId })).toEqual({
      isRemoved: true
    })
    expect((await store.listByUser('t', 'u')).map((device) => device.token)).toEqual([OTHER])
  })

  it("should remove nothing, and answer as for an unknown device, for another user's deviceId", async () => {
    const { service, store } = await boot()
    const { deviceId } = await service.register(reg)
    expect(await service.unregister({ tenantId: 't', userId: 'v', deviceId })).toEqual({
      isRemoved: false
    })
    expect(await service.unregister({ tenantId: 't', userId: 'v', token: TOKEN })).toEqual({
      isRemoved: false
    })
    expect(await service.unregister({ tenantId: 'x', userId: 'u', deviceId })).toEqual({
      isRemoved: false
    })
    expect(await store.listByUser('t', 'u')).toHaveLength(1)
  })

  it('should refuse when neither or both of token and deviceId are given', async () => {
    const { service } = await boot()
    expect(
      (await refusal(() => service.unregister({ tenantId: 't', userId: 'u' } as never))).code
    ).toBe('notification.push_invalid_device')
    expect(
      (
        await refusal(() =>
          service.unregister({
            tenantId: 't',
            userId: 'u',
            token: TOKEN,
            deviceId: 'a'.repeat(16)
          } as never)
        )
      ).code
    ).toBe('notification.push_invalid_device')
  })

  it('should audit requested and succeeded, naming the device and carrying no token', async () => {
    const { service } = await boot()
    const { deviceId } = await service.register(reg)
    entries.length = 0
    await service.unregister({ tenantId: 't', userId: 'u', token: TOKEN })
    expect(entries.map((entry) => entry.outcome)).toEqual(['requested', 'succeeded'])
    expect(entries[0]).toMatchObject({
      verb: 'push_device_unregistered',
      action: 'notification.push_device.unregistered',
      target: deviceId
    })
    expect(entries[1]).toMatchObject({ details: { isRemoved: true } })
    expect(JSON.stringify(entries)).not.toContain(TOKEN)
  })

  it('should refuse with 503 and remove nothing when the requested entry is not written', async () => {
    const { service, store } = await boot()
    await service.register(reg)
    const sink = failingSink(() => true)
    const failing = await boot({ store, sink })
    const error = await refusal(() =>
      failing.service.unregister({ tenantId: 't', userId: 'u', token: TOKEN })
    )
    expect(error.code).toBe('notification.audit_failed')
    expect(error.getStatus()).toBe(503)
    expect(await store.listByUser('t', 'u')).toHaveLength(1)
  })

  it('should write failed and rethrow when the store throws', async () => {
    const store = new InMemoryPushDeviceStore()
    jest.spyOn(store, 'remove').mockRejectedValue(new Error('down'))
    const { service } = await boot({ store })
    const error = await refusal(() =>
      service.unregister({ tenantId: 't', userId: 'u', token: TOKEN })
    )
    expect(error.code).toBe('notification.push_device_store_unavailable')
    expect(entries.map((entry) => entry.outcome)).toEqual(['requested', 'failed'])
  })

  it('should find a deviceId with one listByUser call for the user and no countAll', async () => {
    const { service, store } = await boot()
    const listAll = jest.spyOn(store, 'countAll')
    const listByUser = jest.spyOn(store, 'listByUser')
    const { deviceId } = await service.register(reg)
    listByUser.mockClear()
    await service.unregister({ tenantId: 't', userId: 'u', deviceId })
    expect(listByUser).toHaveBeenCalledTimes(1)
    expect(listByUser).toHaveBeenCalledWith('t', 'u')
    expect(listAll).not.toHaveBeenCalled()
  })

  it("should remove the device the deviceId names, and keep the user's other devices", async () => {
    const { service, store } = await boot()
    await service.register(reg)
    const second = await service.register({ ...reg, token: OTHER })
    await expect(
      service.unregister({ tenantId: 't', userId: 'u', deviceId: second.deviceId })
    ).resolves.toEqual({ isRemoved: true })
    const kept = await store.listByUser('t', 'u')
    expect(kept.map((device) => device.token)).toEqual([TOKEN])
  })

  it("should treat a lookup answer that holds another user's device as the store failing", async () => {
    const { service, store } = await boot()
    const { deviceId } = await service.register(reg)
    const own = await store.listByUser('t', 'u')
    entries = []
    jest
      .spyOn(store, 'listByUser')
      .mockResolvedValue(own.map((device) => ({ ...device, userId: 'v' })))
    const error = await refusal(() => service.unregister({ tenantId: 't', userId: 'u', deviceId }))
    expect(error.code).toBe('notification.push_device_store_unavailable')
    expect(entries).toEqual([])
  })
})

describe('PushDeviceService writes never carry a token', () => {
  const token = TOKEN

  it('should keep the token and the label out of answers, entries, logs and errors', async () => {
    const seen: unknown[] = []
    const bad: Array<[string, () => Promise<unknown>]> = []
    const store = new InMemoryPushDeviceStore()
    const { service } = await boot({
      store,
      sink: failingSink((entry) => entry.outcome === 'succeeded')
    })
    seen.push(await service.register(reg))
    seen.push(await service.unregister({ tenantId: 't', userId: 'u', token }))
    bad.push(['refusal', () => service.register({ ...reg, platform: 'x' as never, label: LABEL })])
    bad.push(['bad token', () => service.register({ ...reg, token: `${token} ${token}` })])
    for (const [, call] of bad) {
      seen.push(await refusal(call))
    }
    const down = await boot({ sink: failingSink(() => true) })
    seen.push(await refusal(() => down.service.register(reg)))
    const crashing = new InMemoryPushDeviceStore()
    jest.spyOn(crashing, 'upsert').mockRejectedValue(new Error(`boom ${token} ${LABEL}`))
    const crashed = await boot({ store: crashing })
    seen.push(await refusal(() => crashed.service.register(reg)))
    seen.push(entries, logged)
    const text = everything(seen)
    expect(text).not.toContain(token)
    expect(text).not.toContain(LABEL)
  })
})

describe('PushDeviceService with a store whose answer is wrong', () => {
  it.each([[{ isNew: 'yes' }], [null], ['new']])(
    'should treat the upsert answer %p as the store failing',
    async (answer) => {
      const store: IPushDeviceStore = Object.assign(new InMemoryPushDeviceStore(), {
        upsert: async (_device: PushDevice) => answer as never
      })
      const { service } = await boot({ store })
      expect((await refusal(() => service.register(reg))).code).toBe(
        'notification.push_device_store_unavailable'
      )
      expect(entries.map((entry) => entry.outcome)).toEqual(['requested', 'failed'])
    }
  )

  it('should treat a wrong remove answer as the store failing', async () => {
    const store: IPushDeviceStore = Object.assign(new InMemoryPushDeviceStore(), {
      remove: async () => 'yes' as never
    })
    const { service } = await boot({ store })
    expect(
      (await refusal(() => service.unregister({ tenantId: 't', userId: 'u', token: TOKEN }))).code
    ).toBe('notification.push_device_store_unavailable')
  })
})

describe('PushDeviceService under forRootAsync', () => {
  it('should register, audit through the configured sink and unregister', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          useFactory: () => ({
            push: { provider, devices: { store: InMemoryPushDeviceStore, idSecret: SECRET } },
            audit: {
              repository: { name: 'sink', create: async (entry) => void entries.push(entry) }
            }
          })
        })
      ]
    }).compile()
    const service = moduleRef.get(PushDeviceService)
    const { deviceId } = await service.register(reg)
    expect(await service.unregister({ tenantId: 't', userId: 'u', deviceId })).toEqual({
      isRemoved: true
    })
    expect(entries.map((entry) => `${entry.verb}:${entry.outcome}`)).toEqual([
      'push_device_registered:requested',
      'push_device_registered:succeeded',
      'push_device_unregistered:requested',
      'push_device_unregistered:succeeded'
    ])
  })
})

describe('PushDeviceService audit under a changed realm', () => {
  // A sink is host code: what it changed in the realm is refused, and nothing is applied.
  it('should refuse a register whose requested entry changed the realm, and apply nothing', async () => {
    const sink: INotificationLogRepository = {
      name: 'sink',
      create: async () => {
        Object.defineProperty(Object.prototype, 'planted', { configurable: true, value: 1 })
      }
    }
    entries = []
    const { service, store } = await boot({ sink })

    try {
      await expect(service.register(reg)).rejects.toMatchObject({
        code: 'notification.invalid_scope_identifier'
      })
    } finally {
      delete (Object.prototype as { planted?: number }).planted
    }
    await expect(store.countAll()).resolves.toBe(0)
  })
})

describe('PushDeviceService.register without a label', () => {
  it('should store the device with no label', async () => {
    entries = []
    const { service, store } = await boot()
    const { label: _omitted, ...bare } = reg

    await service.register(bare)

    const [view] = await service.listForUser({ tenantId: 't', userId: 'u' })
    expect(view).toMatchObject({ platform: 'android' })
    expect(view).not.toHaveProperty('label')
    const [stored] = await store.listByUser('t', 'u')
    expect(stored).not.toHaveProperty('label')
  })
})
