/**
 * @fileoverview Holds `sendTest` to one rule about the audit repository: it is judged by the
 * `create` it runs, not by its class, so a subclass of the no-op repository that overrides
 * `create` is a delivery log and one that inherits the discarding `create` is not.
 * @layer admin
 */

import { Test } from '@nestjs/testing'

import {
  BymaxNotificationModule,
  DefaultTemplateRenderer,
  InMemoryNotificationLogRepository,
  InMemoryOtpStorage,
  NoOpNotificationLogRepository,
  NotificationException
} from '@bymax-one/nest-notification'
import type { IEmailProvider, INotificationLogRepository } from '@bymax-one/nest-notification'

import { BymaxNotificationAdminModule } from './bymax-notification-admin.module'
import { NotificationAdminService } from './notification-admin.service'
import { InMemoryTestSendThrottle } from './in-memory-test-send-throttle'

const relay = {
  name: 'relay',
  isConfigured: (): boolean => true,
  send: jest.fn(async (_message: unknown) => ({ messageId: 'm1' }))
} satisfies IEmailProvider

class EmptySubclass extends NoOpNotificationLogRepository {}

class OverridingSubclass extends NoOpNotificationLogRepository {
  override async create(): Promise<void> {}
}

const shapes: ReadonlyArray<readonly [string, () => INotificationLogRepository, boolean]> = [
  ['the stock no-op repository', () => new NoOpNotificationLogRepository(), false],
  ['an empty subclass of it, which still discards', () => new EmptySubclass(), false],
  ['a subclass that overrides create', () => new OverridingSubclass(), true],
  [
    'an object that implements the interface on its own',
    () => ({ name: 'own', create: async () => {} }),
    true
  ],
  ['the in-memory repository', () => new InMemoryNotificationLogRepository(), true],
  [
    'a no-op instance given its own create',
    () => Object.assign(new NoOpNotificationLogRepository(), { create: async () => {} }),
    true
  ]
]

async function buildService(): Promise<NotificationAdminService> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      BymaxNotificationModule.forRoot({
        email: {
          provider: relay,
          defaultFrom: 'Acme <noreply@acme.com>',
          templateRenderer: new DefaultTemplateRenderer({
            templates: { 'welcome::en': { subject: 'Welcome', html: '<p>Hi</p>' } }
          })
        },
        otp: { storage: new InMemoryOtpStorage(), resendCooldownSeconds: 0 },
        audit: { repository: new InMemoryNotificationLogRepository() }
      }),
      BymaxNotificationAdminModule.forRoot({
        testSend: { store: new InMemoryTestSendThrottle() }
      })
    ]
  }).compile()
  return moduleRef.get(NotificationAdminService)
}

/** The code of the refusal a test send raised, or `null` when it was not refused. */
async function refusalCode(service: NotificationAdminService): Promise<string | null> {
  try {
    await service.sendTest({
      tenantId: 'acme',
      actorUserId: 'admin_1',
      to: 'jane@acme.com',
      key: 'welcome',
      variables: {}
    } as never)
  } catch (error) {
    expect(error).toBeInstanceOf(NotificationException)
    return (error as NotificationException).code
  }
  return null
}

describe('NotificationAdminService.sendTest audit repository', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it.each(shapes)('should read %s by the create it runs', async (_label, repository, isLog) => {
    const service = await buildService()
    const swapped = Object.assign(Object.create(Object.getPrototypeOf(service)), service, {
      logRepository: repository()
    }) as NotificationAdminService

    const code = await refusalCode(swapped)

    expect(code === 'notification.test_send_not_configured').toBe(!isLog)
  })
})
