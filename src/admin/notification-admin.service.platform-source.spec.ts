/**
 * @fileoverview Holds the platform listing to its `source` input: the platform's own entries are
 * read only on request, carry a null tenant, page with a cursor bound to the source, and a reader
 * that cannot read them says so instead of answering an empty page.
 * @layer admin
 */

import { Test } from '@nestjs/testing'

import {
  BymaxNotificationModule,
  DefaultTemplateRenderer,
  InMemoryNotificationLogRepository,
  InMemoryOtpStorage,
  NotificationException
} from '@bymax-one/nest-notification'
import type {
  IEmailProvider,
  INotificationLogReader,
  INotificationLogRepository,
  NotificationLogEntry
} from '@bymax-one/nest-notification'

import { BymaxNotificationAdminModule } from './bymax-notification-admin.module'
import { NotificationAdminService } from './notification-admin.service'
import type { NotificationAdminOptions } from './admin.types'

const NOW = 1_000_000

const relay = {
  name: 'relay',
  isConfigured: (): boolean => true,
  send: jest.fn(async () => ({ messageId: 'm1' })),
  verify: jest.fn(async () => undefined)
} satisfies IEmailProvider & { verify: () => Promise<void> }

const templates = {
  'welcome::en': {
    subject: 'Welcome {{name}}',
    html: '<html><head><title>x</title></head><body><p>Hi {{name}}</p></body></html>',
    text: 'Hi {{name}}',
    meta: { name: 'Welcome', whenSent: 'On sign-up', variables: [{ name: 'name', sample: 'Jane' }] }
  },
  'welcome::pt-BR': {
    subject: 'Bem-vindo {{name}}',
    html: '<p>Oi {{name}}</p>',
    meta: { name: 'Welcome', variables: [{ name: 'name', sample: 'Jane' }] }
  },
  'plain::en': { subject: 'Plain', html: '<p>no variables</p>' }
}

const entry = (patch: Partial<NotificationLogEntry> = {}): NotificationLogEntry => ({
  timestamp: NOW,
  tenantId: 'acme',
  channel: 'email',
  verb: 'sent',
  recipient: 'jane@acme.com',
  providerName: 'relay',
  purpose: 'welcome',
  ...patch
})

interface Built {
  service: NotificationAdminService
  repository: InMemoryNotificationLogRepository
}

async function build(
  admin: NotificationAdminOptions = {},
  repository: INotificationLogRepository = new InMemoryNotificationLogRepository({ now: () => NOW })
): Promise<Built & { repo: INotificationLogRepository }> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      BymaxNotificationModule.forRoot({
        email: {
          provider: relay,
          defaultFrom: 'Acme <noreply@Acme.com>',
          templateRenderer: new DefaultTemplateRenderer({ templates })
        },
        otp: { storage: new InMemoryOtpStorage(), resendCooldownSeconds: 0 },
        audit: { repository }
      }),
      BymaxNotificationAdminModule.forRoot(admin)
    ]
  }).compile()
  return {
    service: moduleRef.get(NotificationAdminService),
    repository: repository as InMemoryNotificationLogRepository,
    repo: repository
  }
}

/** The code of the refusal an attempt raises. */
async function codeOf(attempt: Promise<unknown>): Promise<string> {
  try {
    await attempt
  } catch (error) {
    expect(error).toBeInstanceOf(NotificationException)
    return (error as NotificationException).code
  }
  throw new Error('no refusal')
}

const WINDOW = { from: NOW - 1000, to: NOW + 1000 }

/** A repository that reads tenants and the cross-tenant aggregate, and cannot read the platform's own. */
function withoutPlatformRead(
  inner: InMemoryNotificationLogRepository
): INotificationLogRepository & INotificationLogReader {
  return {
    name: 'tenants-only',
    limits: inner.limits,
    create: (item) => inner.create(item),
    query: (params) => inner.query(params)
  }
}

describe('NotificationAdminService, the platform delivery source', () => {
  it("should read the platform entries with a null tenant, and no tenant's", async () => {
    const { service, repo } = await build()
    await repo.create(entry({ tenantId: null, purpose: 'own' }))
    await repo.create(entry({ tenantId: 'acme', purpose: 'welcome' }))

    const page = await service.listDeliveriesPlatform({ ...WINDOW, source: 'platform' })

    expect(page.items.map((r) => [r.tenantId, r.template])).toEqual([[null, 'own']])
  })

  it.each([[undefined], ['tenants']])(
    'should read every tenant and never the platform entry for source %j',
    async (source) => {
      const { service, repo } = await build()
      await repo.create(entry({ tenantId: null, purpose: 'own' }))
      await repo.create(entry({ tenantId: 'acme', purpose: 'welcome' }))

      const page = await service.listDeliveriesPlatform({ ...WINDOW, source } as never)

      expect(page.items.map((r) => r.tenantId)).toEqual(['acme'])
    }
  )

  it.each([['Platform'], ['all'], [''], [5], [null], [{}]])(
    'should refuse the source %j as an invalid query, reading nothing',
    async (source) => {
      const { service, repository } = await build()
      const query = jest.spyOn(repository, 'query')

      expect(await codeOf(service.listDeliveriesPlatform({ ...WINDOW, source } as never))).toBe(
        'notification.invalid_query'
      )
      expect(query).not.toHaveBeenCalled()
    }
  )

  it('should name the source field in the refusal and nothing else', async () => {
    const { service } = await build()

    const error = (await service
      .listDeliveriesPlatform({ ...WINDOW, source: 'all' } as never)
      .catch((caught: unknown) => caught)) as NotificationException

    expect(error.getResponse()).toMatchObject({
      error: { details: { field: 'source' } }
    })
  })

  it('should answer delivery_log_not_configured for the platform of a reader that cannot read it', async () => {
    const { service, repo } = await build(
      {},
      withoutPlatformRead(new InMemoryNotificationLogRepository({ now: () => NOW }))
    )
    await repo.create(entry())

    expect(await codeOf(service.listDeliveriesPlatform({ ...WINDOW, source: 'platform' }))).toBe(
      'notification.delivery_log_not_configured'
    )
    expect((await service.listDeliveriesPlatform(WINDOW)).items).toHaveLength(1)
    const { deliveryLog } = await service.describeConfig()
    expect([deliveryLog.isReadable, deliveryLog.isPlatformReadable]).toEqual([true, false])
  })

  it('should page the platform entries with a cursor that only the platform read accepts', async () => {
    const { service, repo } = await build()
    for (const purpose of ['a', 'b', 'c']) {
      await repo.create(entry({ tenantId: null, purpose }))
      await repo.create(entry({ tenantId: 'acme', purpose }))
    }
    const first = await service.listDeliveriesPlatform({ ...WINDOW, source: 'platform', limit: 2 })
    const { nextCursor } = first
    expect(nextCursor).not.toBeNull()

    const second = await service.listDeliveriesPlatform({
      ...WINDOW,
      source: 'platform',
      limit: 2,
      cursor: nextCursor as string
    })

    expect(first.items).toHaveLength(2)
    expect(second.items).toHaveLength(1)
    expect([...first.items, ...second.items].every((r) => r.tenantId === null)).toBe(true)
    for (const replay of [
      service.listDeliveriesPlatform({ ...WINDOW, limit: 2, cursor: nextCursor as string }),
      service.listDeliveriesPlatform({
        ...WINDOW,
        source: 'tenants',
        limit: 2,
        cursor: nextCursor as string
      }),
      service.listDeliveries({
        tenantId: 'acme',
        ...WINDOW,
        limit: 2,
        cursor: nextCursor as string
      })
    ]) {
      expect(await codeOf(replay)).toBe('notification.invalid_query')
    }
  })

  it('should refuse a tenants cursor on the platform source', async () => {
    const { service, repo } = await build()
    for (const purpose of ['a', 'b', 'c']) await repo.create(entry({ purpose }))
    const { nextCursor } = await service.listDeliveriesPlatform({ ...WINDOW, limit: 2 })

    expect(
      await codeOf(
        service.listDeliveriesPlatform({
          ...WINDOW,
          source: 'platform',
          limit: 2,
          cursor: nextCursor as string
        })
      )
    ).toBe('notification.invalid_query')
  })
})
