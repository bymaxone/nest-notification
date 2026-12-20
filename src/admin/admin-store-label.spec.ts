/**
 * @fileoverview Every `notification.store_unavailable` the admin subpath raises names the store
 * that did not answer, as `details.store`: each raise site, and each caller of it.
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
import type { IEmailProvider, INotificationLogRepository } from '@bymax-one/nest-notification'

import { withDeadline } from './admin-deadline'
import type { AdminStore } from './admin-deadline'
import { BymaxNotificationAdminModule } from './bymax-notification-admin.module'
import { NotificationAdminService } from './notification-admin.service'
import type { ITestSendThrottle } from './test-send-throttle'

const never = (): Promise<never> => new Promise<never>(() => undefined)
const WINDOW = { from: 0, to: 1000 }

const relay = {
  name: 'relay',
  isConfigured: (): boolean => true,
  send: async () => ({ messageId: 'm1' })
} satisfies IEmailProvider

const details = (error: unknown): unknown =>
  ((error as NotificationException).getResponse() as { error: { details: unknown } }).error.details

async function failure(attempt: Promise<unknown>): Promise<NotificationException> {
  try {
    await attempt
  } catch (error) {
    return error as NotificationException
  }
  throw new Error('no refusal')
}

async function raised(attempt: Promise<unknown>): Promise<NotificationException> {
  try {
    await attempt
  } catch (error) {
    expect(error).toBeInstanceOf(NotificationException)
    expect((error as NotificationException).code).toBe('notification.store_unavailable')
    return error as NotificationException
  }
  throw new Error('no refusal')
}

interface Hooks {
  repository?: INotificationLogRepository
  throttle?: ITestSendThrottle
  renderer?: DefaultTemplateRenderer
  provider?: IEmailProvider
}

async function build(hooks: Hooks = {}): Promise<NotificationAdminService> {
  const repository = hooks.repository ?? new InMemoryNotificationLogRepository()
  const throttle: ITestSendThrottle = hooks.throttle ?? {
    tryAcquire: async () => 'token',
    release: async () => undefined
  }
  const moduleRef = await Test.createTestingModule({
    imports: [
      BymaxNotificationModule.forRoot({
        email: {
          provider: hooks.provider ?? relay,
          defaultFrom: 'Acme <noreply@acme.com>',
          templateRenderer:
            hooks.renderer ??
            new DefaultTemplateRenderer({
              templates: { 'a::en': { subject: 's', html: '<p>x</p>' } }
            })
        },
        otp: { storage: new InMemoryOtpStorage(), resendCooldownSeconds: 0 },
        audit: { repository }
      }),
      BymaxNotificationAdminModule.forRoot({ timeoutMs: 40, testSend: { store: throttle } })
    ]
  }).compile()
  return moduleRef.get(NotificationAdminService)
}

const withLog = (
  patch: Partial<InMemoryNotificationLogRepository>
): InMemoryNotificationLogRepository =>
  Object.assign(new InMemoryNotificationLogRepository(), patch)

describe('the store a refusal names', () => {
  describe('at each raise site of withDeadline', () => {
    it.each<[string, AdminStore]>([
      ['delivery_log', 'delivery_log'],
      ['test_send_throttle', 'test_send_throttle'],
      ['template_renderer', 'template_renderer'],
      ['push_device_store', 'push_device_store'],
      ['config', 'config'],
      ['email_send', 'email_send']
    ])('should carry %s on the timer, on a failure and on a late answer', async (_name, store) => {
      const timer = await raised(withDeadline(10, never, store))
      const failure = await raised(
        withDeadline(
          100,
          async () => {
            throw new Error('down')
          },
          store
        )
      )
      const late = await raised(
        withDeadline(
          20,
          async (deadline) => {
            await deadline.step(
              () => new Promise<void>((resolve) => setTimeout(resolve, 40)),
              store
            )
          },
          'config'
        )
      )

      expect(details(timer)).toEqual({ reason: 'timeout', store })
      expect(details(failure)).toEqual({ store })
      expect(late.code).toBe('notification.store_unavailable')
    })

    it('should name the pending step, and the read again once the step answered', async () => {
      const seen: AdminStore[] = []
      await withDeadline(
        100,
        async (deadline) => {
          seen.push(deadline.storeNow())
          await deadline.step(async () => {
            seen.push(deadline.storeNow())
          }, 'template_renderer')
          seen.push(deadline.storeNow())
        },
        'delivery_log'
      )

      expect(seen).toEqual(['delivery_log', 'template_renderer', 'delivery_log'])
    })

    it('should name the step that failed, not the read', async () => {
      const error = await raised(
        withDeadline(
          100,
          (deadline) =>
            deadline.step(async () => {
              throw new Error('down')
            }, 'template_renderer'),
          'delivery_log'
        )
      )

      expect(details(error)).toEqual({ store: 'template_renderer' })
    })

    it('should name the store on a store_unavailable the store raised itself', async () => {
      const raisedByStore = new NotificationException(
        'STORE_UNAVAILABLE',
        { reason: 'shard' },
        { status: 502, message: 'shard 3 is down' }
      )

      const error = await raised(
        withDeadline(
          100,
          (deadline) =>
            deadline.step(async () => {
              throw raisedByStore
            }, 'template_renderer'),
          'delivery_log'
        )
      )

      expect(details(error)).toEqual({ reason: 'shard', store: 'template_renderer' })
      expect((error.cause as Error).message).toBe(raisedByStore.message)
      expect(error.getStatus()).toBe(502)
      expect(error.message).toBe('shard 3 is down')
    })

    it('should name the store on a detail-less store_unavailable the store raised', async () => {
      const error = await raised(
        withDeadline(
          100,
          () => Promise.reject(new NotificationException('STORE_UNAVAILABLE')),
          'config'
        )
      )

      expect(details(error)).toEqual({ store: 'config' })
    })

    it('should keep a store a refusal already names, and any other refusal unchanged', async () => {
      const named = new NotificationException('STORE_UNAVAILABLE', { store: 'config' })
      const other = new NotificationException('INVALID_QUERY', { field: 'x' })

      await expect(withDeadline(100, () => Promise.reject(named), 'delivery_log')).rejects.toBe(
        named
      )
      await expect(withDeadline(100, () => Promise.reject(other), 'delivery_log')).rejects.toBe(
        other
      )
    })
  })

  describe('at each caller', () => {
    it('should name delivery_log when the reader is late or fails', async () => {
      const late = await build({ repository: withLog({ query: never }) })
      const broken = await build({
        repository: withLog({
          query: async () => {
            throw new Error('down')
          }
        })
      })

      for (const read of [
        (s: NotificationAdminService) => s.listDeliveries({ tenantId: 'acme', ...WINDOW }),
        (s: NotificationAdminService) => s.listDeliveriesPlatform(WINDOW)
      ]) {
        expect(details(await raised(read(late)))).toEqual({
          reason: 'timeout',
          store: 'delivery_log'
        })
        expect(details(await raised(read(broken)))).toEqual({ store: 'delivery_log' })
      }
    })

    it('should name template_renderer when the renderer is late', async () => {
      const renderer = new DefaultTemplateRenderer({ templates: {} })
      renderer.hasTemplate = never
      const service = await build({ renderer })

      const error = await raised(service.previewTemplate({ key: 'a' }))

      expect(details(error)).toEqual({ reason: 'timeout', store: 'template_renderer' })
    })

    it('should name test_send_throttle when the throttle is late or answers no token', async () => {
      const late = await build({ throttle: { tryAcquire: never, release: async () => undefined } })
      const invalid = await build({
        throttle: { tryAcquire: async () => '', release: async () => undefined }
      })
      const send = { tenantId: 'acme', actorUserId: 'admin_1', to: 'jane@acme.com', key: 'a' }

      expect(details(await raised(late.sendTest(send)))).toEqual({
        reason: 'timeout',
        store: 'test_send_throttle'
      })
      expect(details(await raised(invalid.sendTest(send)))).toEqual({
        reason: 'invalid_answer',
        store: 'test_send_throttle'
      })
    })

    it('should name email_send when the send is late before the provider is called', async () => {
      const renderer = new DefaultTemplateRenderer({
        templates: { 'a::en': { subject: 's', html: '<p>x</p>' } }
      })
      renderer.render = never as never
      const service = await build({ renderer })

      const error = await raised(
        service.sendTest({
          tenantId: 'acme',
          actorUserId: 'admin_1',
          to: 'jane@acme.com',
          key: 'a'
        })
      )

      expect(details(error)).toEqual({ reason: 'timeout', store: 'email_send' })
    })

    it('should answer test_send_timed_out, not a store label, when the relay is in flight at the deadline', async () => {
      const hung = { ...relay, send: never }
      const service = await build({ provider: hung })

      const error = await failure(
        service.sendTest({
          tenantId: 'acme',
          actorUserId: 'admin_1',
          to: 'jane@acme.com',
          key: 'a'
        })
      )

      expect(error.code).toBe('notification.test_send_timed_out')
    })
  })
})
