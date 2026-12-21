/**
 * @fileoverview Holds the wiring of `inbox`: both registration forms register the service and its
 * store, with and without the option.
 * @layer infrastructure
 */

import { Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import {
  BYMAX_NOTIFICATION_INBOX_ANNOUNCER,
  BYMAX_NOTIFICATION_INBOX_STORE
} from './bymax-notification.constants'
import { NotificationCapabilitiesContributor } from './bymax-notification.capabilities'
import { BymaxNotificationModule } from './bymax-notification.module'
import { InMemoryInboxStore } from './inbox/in-memory-inbox.store'
import { InboxService } from './inbox/inbox.service'
import type { IInboxAnnouncer, InboxAnnouncement } from './interfaces/inbox-announcer.interface'
import type { BymaxNotificationModuleOptions } from './interfaces/notification-module-options.interface'
import { InMemoryNotificationPreferenceStore } from './preferences/in-memory-preference.store'

const push = {
  provider: {
    name: 'push',
    isConfigured: () => true,
    send: async () => ({ results: [] })
  }
}
const SCOPE = { tenantId: 't', userId: 'u' }

type Form = (
  options: BymaxNotificationModuleOptions
) => ReturnType<typeof BymaxNotificationModule.forRoot>

const FORMS: Array<[string, Form]> = [
  ['forRoot', (options) => BymaxNotificationModule.forRoot(options)],
  ['forRootAsync', (options) => BymaxNotificationModule.forRootAsync({ useFactory: () => options })]
]

describe.each(FORMS)('inbox registration with %s', (_label, register) => {
  const compile = (options: BymaxNotificationModuleOptions) =>
    Test.createTestingModule({ imports: [register({ push, ...options })] }).compile()

  it('registers the service over a configured store instance', async () => {
    const store = new InMemoryInboxStore()
    const moduleRef = await compile({ inbox: { store } })

    expect(moduleRef.get(BYMAX_NOTIFICATION_INBOX_STORE)).toBe(store)
    await expect(moduleRef.get(InboxService).countUnread(SCOPE)).resolves.toEqual({ unread: 0 })
  })

  // A host module that injects the token needs it exported, which `get` does not show.
  it('exports the store token to a module that injects it', async () => {
    const store = new InMemoryInboxStore()
    @Module({
      providers: [
        {
          provide: 'HELD',
          useFactory: (held: unknown) => held,
          inject: [BYMAX_NOTIFICATION_INBOX_STORE]
        }
      ],
      exports: ['HELD']
    })
    class Consumer {}
    const moduleRef = await Test.createTestingModule({
      imports: [register({ push, inbox: { store } }), Consumer]
    }).compile()

    expect(moduleRef.get('HELD')).toBe(store)
  })

  it('hands each write to a configured announcer instance', async () => {
    const events: InboxAnnouncement[] = []
    const announcer: IInboxAnnouncer = { announce: (event) => void events.push(event) }
    const moduleRef = await compile({ inbox: { store: new InMemoryInboxStore(), announcer } })
    const inbox = moduleRef.get(InboxService)

    await inbox.publish({ ...SCOPE, type: 'a', title: 'b' })

    expect(moduleRef.get(BYMAX_NOTIFICATION_INBOX_ANNOUNCER)).toBe(announcer)
    expect(inbox.describeConfig().hasAnnouncer).toBe(true)
    expect(events.map(({ kind, unread }) => [kind, unread])).toEqual([['created', 1]])
  })

  // The service is handed the preferences by the container, which a hand-built one does not show.
  it('refuses a publish the recipient switched off through the module', async () => {
    const store = new InMemoryInboxStore()
    const preferenceStore = new InMemoryNotificationPreferenceStore()
    const overrides = { order: { in_app: false } }
    await preferenceStore.set(SCOPE.tenantId, SCOPE.userId, { overrides, updatedAt: 0 }, null)
    const moduleRef = await compile({
      inbox: { store },
      preferences: {
        store: preferenceStore,
        events: [{ key: 'order', channels: ['in_app'], defaults: { in_app: true } }]
      }
    })

    await expect(
      moduleRef
        .get(InboxService)
        .publish({ ...SCOPE, type: 'a', title: 'b', preference: { event: 'order' } })
    ).resolves.toEqual({ id: null, isSkipped: true })
    await expect(moduleRef.get(InboxService).countUnread(SCOPE)).resolves.toEqual({ unread: 0 })
  })

  it('instantiates an announcer class', async () => {
    class Announcer implements IInboxAnnouncer {
      announce(): void {}
    }
    const moduleRef = await compile({
      inbox: { store: InMemoryInboxStore, announcer: Announcer }
    })

    expect(moduleRef.get(BYMAX_NOTIFICATION_INBOX_ANNOUNCER)).toBeInstanceOf(Announcer)
  })

  it('exports every token it provides', () => {
    const { providers = [], exports = [] } = register({
      push,
      inbox: { store: InMemoryInboxStore, announcer: { announce: () => undefined } }
    })
    const tokens = providers
      .map((provider) => (typeof provider === 'function' ? provider : provider.provide))
      .filter((token) => String(token) !== 'Symbol(RAW_NOTIFICATION_OPTIONS)')
      // Found by its metadata, never injected, so it is not exported.
      .filter((token) => token !== NotificationCapabilitiesContributor)

    expect(exports).toEqual(expect.arrayContaining(tokens))
  })

  it('instantiates a store class', async () => {
    const moduleRef = await compile({ inbox: { store: InMemoryInboxStore } })

    expect(moduleRef.get(BYMAX_NOTIFICATION_INBOX_STORE)).toBeInstanceOf(InMemoryInboxStore)
    expect(moduleRef.get(InboxService).describeConfig()).toMatchObject({
      isConfigured: true,
      store: 'memory',
      maxItemsPerUser: 200,
      retentionSeconds: 7_776_000
    })
  })

  // Without the option the service still resolves, so a host can ask before it calls.
  it('registers a service that says it is not configured and refuses without the option', async () => {
    const moduleRef = await compile({})
    const inbox = moduleRef.get(InboxService)

    expect(inbox.describeConfig()).toEqual({
      isConfigured: false,
      store: null,
      maxItemsPerUser: null,
      retentionSeconds: null,
      hasAnnouncer: false,
      defaultLimit: null,
      maxLimit: null
    })
    for (const call of [inbox.list(SCOPE), inbox.countUnread(SCOPE)]) {
      await expect(call).rejects.toMatchObject({
        response: { error: { code: 'notification.inbox_not_configured' } }
      })
    }
  })

  // Unset refuses every call, so a null needs no refusal of its own.
  it('reads a null section as absent', async () => {
    const moduleRef = await compile({ inbox: null as never })

    expect(moduleRef.get(InboxService).describeConfig().isConfigured).toBe(false)
  })

  it('names the section when it is not an object', async () => {
    await expect(async () => compile({ inbox: 5 as never })).rejects.toThrow('options.inbox ')
  })

  it.each([
    ['no store', {}, 'inbox.store'],
    ['maxItemsPerUser of 0', { store: InMemoryInboxStore, maxItemsPerUser: 0 }, 'maxItemsPerUser'],
    [
      'maxItemsPerUser of 1001',
      { store: InMemoryInboxStore, maxItemsPerUser: 1001 },
      'at most 1000'
    ],
    [
      'retentionSeconds of 0',
      { store: InMemoryInboxStore, retentionSeconds: 0 },
      'retentionSeconds'
    ],
    [
      'a retention whose milliseconds are not exact',
      { store: InMemoryInboxStore, retentionSeconds: Number.MAX_SAFE_INTEGER },
      'at most 9007199254740'
    ]
  ])('refuses %s', async (_title, inbox, message) => {
    await expect(async () => compile({ inbox: inbox as never })).rejects.toThrow(message)
  })

  it.each([
    [1, 1],
    [1000, 9_007_199_254_740]
  ])('accepts the bounds %i and %i', async (maxItemsPerUser, retentionSeconds) => {
    const moduleRef = await compile({
      inbox: { store: InMemoryInboxStore, maxItemsPerUser, retentionSeconds }
    })

    expect(moduleRef.get(InboxService).describeConfig()).toMatchObject({
      maxItemsPerUser,
      retentionSeconds
    })
  })
})
