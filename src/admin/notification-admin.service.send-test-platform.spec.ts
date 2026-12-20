/**
 * @fileoverview Holds `sendTestPlatform` to the contract of `sendTest`, for the platform's own mail: the
 * same input refusals, cooldown and slot rules, on a key space of its own, with the send audited
 * under a null tenant, the administrator and the test mark, never with the address.
 * @layer admin
 */

import { Test } from '@nestjs/testing'

import {
  BymaxNotificationModule,
  DefaultTemplateRenderer,
  EmailService,
  InMemoryNotificationLogRepository,
  InMemoryOtpStorage,
  NotificationException
} from '@bymax-one/nest-notification'
import type {
  BymaxNotificationModuleOptions,
  IEmailProvider,
  INotificationLogRepository,
  NotificationLogEntry
} from '@bymax-one/nest-notification'

import { BymaxNotificationAdminModule } from './bymax-notification-admin.module'
import { NotificationAdminService } from './notification-admin.service'
import type { NotificationAdminOptions } from './admin.types'
import { InMemoryTestSendThrottle } from './in-memory-test-send-throttle'
import { testSendKey, testSendPlatformKey } from './test-send-throttle'
import type { ITestSendThrottle } from './test-send-throttle'

const NOW = 1_000_000
const TO = 'jane@acme.com'

const relay = {
  name: 'relay',
  isConfigured: (): boolean => true,
  send: jest.fn(async (_message: unknown) => ({ messageId: 'm1' }))
} satisfies IEmailProvider

const templates = {
  'welcome::en': { subject: 'Welcome {{name}}', html: '<p>Hi {{name}}</p>', text: 'Hi {{name}}' },
  'already::en': { subject: '[TEST] Already', html: '<p>x</p>' },
  'nested::en': { subject: 'Hi {{user.name}}', html: '<p>{{user.name}}</p>' }
}

const never = (): Promise<never> => new Promise<never>(() => undefined)

interface Built {
  service: NotificationAdminService
  repository: InMemoryNotificationLogRepository
  throttle: ITestSendThrottle
  clock: { now: number }
  renderer: DefaultTemplateRenderer
  /** The mail service, looked up when asked: a host without the channel has none. */
  email: () => EmailService
  /** Every entry the repository was asked to write, in order. */
  created: NotificationLogEntry[]
}

/** The host module's options: e-mail and audit are each left out on request. */
function hostOptions(
  renderer: DefaultTemplateRenderer,
  repository: INotificationLogRepository,
  withoutEmail: boolean,
  withoutAudit: boolean
): BymaxNotificationModuleOptions {
  return {
    ...(withoutEmail
      ? {}
      : {
          email: {
            provider: relay,
            defaultFrom: 'Acme <noreply@acme.com>',
            templateRenderer: renderer
          }
        }),
    otp: { storage: new InMemoryOtpStorage(), resendCooldownSeconds: 0 },
    ...(withoutAudit
      ? {}
      : { audit: { repository, maskRecipient: (to: string) => to.replace(/^[^@]+/, '***') } })
  }
}

async function build(
  admin: NotificationAdminOptions = {},
  extra: {
    repository?: INotificationLogRepository
    throttle?: ITestSendThrottle
    withAudit?: boolean
    withoutTestSend?: boolean
    withoutEmail?: boolean
  } = {}
): Promise<Built> {
  const clock = { now: NOW }
  const repository =
    (extra.repository as InMemoryNotificationLogRepository | undefined) ??
    new InMemoryNotificationLogRepository({ now: () => clock.now })
  const throttle = extra.throttle ?? new InMemoryTestSendThrottle({ now: () => clock.now })
  const renderer = new DefaultTemplateRenderer({ templates, enableNestedPaths: true })
  const created: NotificationLogEntry[] = []
  const write = repository.create.bind(repository)
  repository.create = async (entry: NotificationLogEntry): Promise<void> => {
    created.push(entry)
    return write(entry)
  }
  const moduleRef = await Test.createTestingModule({
    imports: [
      BymaxNotificationModule.forRoot(
        hostOptions(renderer, repository, extra.withoutEmail === true, extra.withAudit === false)
      ),
      BymaxNotificationAdminModule.forRoot(
        extra.withoutTestSend === true ? admin : { testSend: { store: throttle }, ...admin }
      )
    ]
  }).compile()
  return {
    service: moduleRef.get(NotificationAdminService),
    repository,
    throttle,
    clock,
    renderer,
    email: () => moduleRef.get(EmailService),
    created
  }
}

const input = (
  patch: Record<string, unknown> = {}
): Parameters<NotificationAdminService['sendTestPlatform']>[0] =>
  ({
    actorUserId: 'admin_1',
    to: TO,
    key: 'welcome',
    variables: { name: 'Jane' },
    ...patch
  }) as never

/** The `details` a refusal carries in its response body. */
function detailsOf(error: NotificationException): unknown {
  return (error.getResponse() as { error: { details: unknown } }).error.details
}

async function failure(attempt: Promise<unknown>): Promise<NotificationException> {
  try {
    await attempt
  } catch (error) {
    expect(error).toBeInstanceOf(NotificationException)
    return error as NotificationException
  }
  throw new Error('no refusal')
}

describe('NotificationAdminService.sendTestPlatform', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    relay.send.mockImplementation(async () => ({ messageId: 'm1' }))
  })

  describe('when it is not configured', () => {
    it('should refuse, and send, read and write nothing, with no testSend option', async () => {
      const { service, created, renderer } = await build({}, { withoutTestSend: true })
      const render = jest.spyOn(renderer, 'render')

      const error = await failure(service.sendTestPlatform(input()))

      expect(error.code).toBe('notification.test_send_not_configured')
      expect(relay.send).not.toHaveBeenCalled()
      expect(render).not.toHaveBeenCalled()
      expect(created).toEqual([])
    })

    it('should refuse when the audit repository is the no-op one', async () => {
      const { service } = await build({}, { withAudit: false })

      const error = await failure(service.sendTestPlatform(input()))

      expect(error.code).toBe('notification.test_send_not_configured')
      expect(relay.send).not.toHaveBeenCalled()
    })
  })

  describe('the input', () => {
    it.each([
      ['no actor', { actorUserId: '' }, 'notification.invalid_query'],
      ['an actor that is not text', { actorUserId: 5 }, 'notification.invalid_query'],
      ['no recipient', { to: '' }, 'notification.email_invalid_recipient'],
      ['a recipient that is not text', { to: 7 }, 'notification.email_invalid_recipient'],
      ['no key', { key: '' }, 'notification.invalid_query'],
      ['a key that is not text', { key: {} }, 'notification.invalid_query']
    ])(
      'should refuse %s before the throttle, the renderer or the relay',
      async (_label, patch, code) => {
        const { service, throttle, created, renderer } = await build()
        const acquire = jest.spyOn(throttle, 'tryAcquire')
        const render = jest.spyOn(renderer, 'render')

        const error = await failure(service.sendTestPlatform(input(patch)))

        expect(error.code).toBe(code)
        expect(acquire).not.toHaveBeenCalled()
        expect(render).not.toHaveBeenCalled()
        expect(relay.send).not.toHaveBeenCalled()
        expect(created).toEqual([])
      }
    )

    it('should refuse an input that is not an object', async () => {
      const { service } = await build()

      expect((await failure(service.sendTestPlatform(undefined as never))).code).toBe(
        'notification.invalid_query'
      )
    })
  })

  describe('a send', () => {
    it('should send once with the test prefix and answer the message id', async () => {
      const { service } = await build()

      const result = await service.sendTestPlatform(input())

      expect(result).toStrictEqual({ messageId: 'm1' })
      expect(relay.send).toHaveBeenCalledTimes(1)
      expect(relay.send.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({ to: TO, subject: '[TEST] Welcome Jane' })
      )
    })

    it('should write one audit entry with a null tenant, the administrator and the test mark', async () => {
      const { service, created } = await build()

      await service.sendTestPlatform(input())

      const [entry, ...rest] = created
      expect(rest).toEqual([])
      expect(entry).toEqual(
        expect.objectContaining({
          tenantId: null,
          channel: 'email',
          verb: 'sent',
          userId: 'admin_1',
          purpose: 'welcome',
          metadata: { isTest: true }
        })
      )
      expect(entry?.recipient).toBe('***@acme.com')
      expect(JSON.stringify(entry)).not.toContain('jane@acme.com')
    })

    it('should audit a failed send with a null tenant, the same mark and the administrator', async () => {
      relay.send.mockRejectedValueOnce(new Error('relay down'))
      const { service, created } = await build()

      const error = await failure(service.sendTestPlatform(input()))

      expect(error.code).toBe('notification.email_send_failed')
      expect(created).toEqual([
        expect.objectContaining({
          tenantId: null,
          verb: 'failed',
          userId: 'admin_1',
          metadata: { isTest: true }
        })
      ])
    })

    it('should ignore a tenant a caller adds to the input', async () => {
      const { service, created } = await build()

      await service.sendTestPlatform(input({ tenantId: 'globex' }))

      expect(created[0]?.tenantId).toBeNull()
    })

    it('should not read the tenant a caller adds to the input', async () => {
      const { service, created } = await build()
      const hostile = input()
      Object.defineProperty(hostile, 'tenantId', {
        get: () => {
          throw new Error('the platform send must not read a tenant')
        }
      })

      await service.sendTestPlatform(hostile)

      expect(created[0]?.tenantId).toBeNull()
    })
  })

  describe('the cooldown', () => {
    it('should take the platform slot of the actor, keyed without the actor or the address', async () => {
      const store = new InMemoryTestSendThrottle({ now: () => NOW })
      const { service } = await build({ testSend: { store, cooldownSeconds: 30 } })
      const acquire = jest.spyOn(store, 'tryAcquire')

      await service.sendTestPlatform(input())

      const [key, ttl] = acquire.mock.calls[0] ?? []
      expect(key).toBe(testSendPlatformKey('admin_1'))
      expect(ttl).toBe(30)
      expect(key).not.toContain('admin_1')
      expect(key).not.toContain('jane')
    })

    it('should reject a second send of the same actor inside the cooldown, and render nothing', async () => {
      const { service, renderer } = await build()
      await service.sendTestPlatform(input())
      relay.send.mockClear()
      const render = jest.spyOn(renderer, 'render')

      const error = await failure(service.sendTestPlatform(input({ to: 'other@acme.com' })))

      expect(error.code).toBe('notification.test_send_cooldown_active')
      expect(detailsOf(error)).toEqual({ retryAfterSeconds: 60 })
      expect(render).not.toHaveBeenCalled()
      expect(relay.send).not.toHaveBeenCalled()
    })

    it('should not cut another administrator off', async () => {
      const { service } = await build()
      await service.sendTestPlatform(input())

      await expect(
        service.sendTestPlatform(input({ actorUserId: 'admin_2' }))
      ).resolves.toStrictEqual({ messageId: 'm1' })
    })

    it("should keep its slot apart from the same actor's earlier tenant send", async () => {
      const { service } = await build()

      await service.sendTest({ ...input(), tenantId: 'acme' })
      await expect(service.sendTestPlatform(input())).resolves.toStrictEqual({ messageId: 'm1' })
      expect(testSendPlatformKey('admin_1')).not.toBe(testSendKey('acme', 'admin_1'))
      await expect(service.sendTest({ ...input(), tenantId: 'acme' })).rejects.toMatchObject({
        code: 'notification.test_send_cooldown_active'
      })
    })

    it("should leave the same actor's tenant slot free after a platform send", async () => {
      const { service } = await build()

      await service.sendTestPlatform(input())

      await expect(service.sendTest({ ...input(), tenantId: 'acme' })).resolves.toStrictEqual({
        messageId: 'm1'
      })
      await expect(service.sendTestPlatform(input())).rejects.toMatchObject({
        code: 'notification.test_send_cooldown_active'
      })
    })

    it('should let the same administrator send again once the cooldown has passed', async () => {
      const { service, clock } = await build()
      await service.sendTestPlatform(input())
      clock.now += 61_000

      await expect(service.sendTestPlatform(input())).resolves.toStrictEqual({ messageId: 'm1' })
    })
  })

  describe('giving the slot back', () => {
    it('should release it when the template does not exist, and let the next send through', async () => {
      const { service, throttle } = await build()
      const release = jest.spyOn(throttle, 'release')

      const error = await failure(service.sendTestPlatform(input({ key: 'missing' })))

      expect(error.code).toBe('notification.template_not_found')
      expect(release).toHaveBeenCalledTimes(1)
      await service.sendTestPlatform(input())
      expect(relay.send).toHaveBeenCalledTimes(1)
    })

    it('should keep the slot when the provider fails, since the outcome is not known', async () => {
      relay.send.mockRejectedValueOnce(new Error('relay down'))
      const { service, throttle } = await build()
      const release = jest.spyOn(throttle, 'release')
      await failure(service.sendTestPlatform(input()))

      const error = await failure(service.sendTestPlatform(input()))

      expect(release).not.toHaveBeenCalled()
      expect(error.code).toBe('notification.test_send_cooldown_active')
    })

    it('should answer test_send_timed_out and keep the slot when the relay call is in flight at the time', async () => {
      relay.send.mockImplementationOnce(never)
      const { service } = await build({ timeoutMs: 50 })

      const error = await failure(service.sendTestPlatform(input()))

      expect(error.code).toBe('notification.test_send_timed_out')
      expect((await failure(service.sendTestPlatform(input()))).code).toBe(
        'notification.test_send_cooldown_active'
      )
    })
  })

  describe('a store that does not answer', () => {
    it('should answer store_unavailable when the throttle throws, and send nothing', async () => {
      const { service, throttle } = await build()
      jest.spyOn(throttle, 'tryAcquire').mockRejectedValue(new Error('down'))

      const error = await failure(service.sendTestPlatform(input()))

      expect(error.code).toBe('notification.store_unavailable')
      expect(relay.send).not.toHaveBeenCalled()
    })
  })
})
