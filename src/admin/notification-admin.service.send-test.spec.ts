/**
 * @fileoverview Holds `sendTest` to its contract on a real module: nothing is read or sent until
 * the feature is configured and the input is valid, one administrator sends one test per
 * cooldown, a refusal before dispatch gives the slot back and an unknown outcome keeps it, and
 * the send is audited with the administrator and the test mark, never with the address.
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
import { testSendKey } from './test-send-throttle'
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

/** A value of the wrong kind where a body part is expected, as a renderer that misbehaves gives. */
function notText(): string {
  const value: unknown = 5
  return value as string
}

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
): Parameters<NotificationAdminService['sendTest']>[0] =>
  ({
    tenantId: 'acme',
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

describe('NotificationAdminService.sendTest', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    relay.send.mockImplementation(async () => ({ messageId: 'm1' }))
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  describe('when it is not configured', () => {
    it('should refuse, and send, read and write nothing, with no testSend option', async () => {
      const { service, created, renderer } = await build({}, { withoutTestSend: true })
      const render = jest.spyOn(renderer, 'render')

      const error = await failure(service.sendTest(input({ actorUserId: '' })))

      expect(error.code).toBe('notification.test_send_not_configured')
      expect(relay.send).not.toHaveBeenCalled()
      expect(render).not.toHaveBeenCalled()
      expect(created).toEqual([])
    })

    it('should refuse when the module has no audit repository at all', async () => {
      const { service, throttle } = await build()
      const bare = Object.assign(Object.create(Object.getPrototypeOf(service)), service, {
        logRepository: null
      }) as NotificationAdminService
      const acquire = jest.spyOn(throttle, 'tryAcquire')

      const error = await failure(bare.sendTest(input()))

      expect(error.code).toBe('notification.test_send_not_configured')
      expect(acquire).not.toHaveBeenCalled()
      expect(relay.send).not.toHaveBeenCalled()
    })

    it('should refuse when the audit repository is the no-op one', async () => {
      const { service } = await build({}, { withAudit: false })

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.test_send_not_configured')
      expect(relay.send).not.toHaveBeenCalled()
    })
  })

  describe('the input', () => {
    it.each([
      ['a blank actor', { actorUserId: '   ' }, 'actorUserId'],
      ['no actor', { actorUserId: undefined }, 'actorUserId'],
      ['an actor with a control character', { actorUserId: 'a\u0007b' }, 'actorUserId'],
      ['an actor of 129 characters', { actorUserId: 'a'.repeat(129) }, 'actorUserId'],
      ['an actor that is a number', { actorUserId: 7 }, 'actorUserId'],
      ['a blank tenant', { tenantId: '' }, 'tenantId'],
      ['a bad key', { key: 'a b' }, 'key'],
      ['no key', { key: undefined }, 'key'],
      ['a bad locale', { locale: 'not a locale' }, 'locale'],
      ['bad variables', { variables: { name: 1 } }, 'variables']
    ])('should refuse %s with invalid_query and take no slot', async (_name, patch, field) => {
      const { service, throttle } = await build()
      const acquire = jest.spyOn(throttle, 'tryAcquire')

      const error = await failure(service.sendTest(input(patch)))

      expect(error.code).toBe('notification.invalid_query')
      expect(detailsOf(error)).toEqual({ field })
      expect(acquire).not.toHaveBeenCalled()
      expect(relay.send).not.toHaveBeenCalled()
    })

    it.each([
      'a@b.com, c@d.com',
      'Jane <jane@acme.com>',
      'jane@acme.com\r\nBcc: x@y.com',
      'jane@\nacme.com',
      'nobody',
      ''
    ])('should refuse the recipient %j as not a single mailbox, taking no slot', async (to) => {
      const { service, throttle } = await build()
      const acquire = jest.spyOn(throttle, 'tryAcquire')

      const error = await failure(service.sendTest(input({ to })))

      expect(error.code).toBe('notification.email_invalid_recipient')
      expect(acquire).not.toHaveBeenCalled()
      expect(relay.send).not.toHaveBeenCalled()
    })

    it('should send to the recipient without the spaces around it', async () => {
      const { service } = await build()

      await service.sendTest(input({ to: `  ${TO}\t` }))

      expect(relay.send).toHaveBeenCalledWith(expect.objectContaining({ to: TO }))
    })

    it.each([
      ['null', null],
      ['a string', 'x'],
      ['a number', 7]
    ])('should refuse an input that is %s, naming the input', async (_label, raw) => {
      const { service } = await build()

      const error = await failure(service.sendTest(raw as never))

      expect(error.code).toBe('notification.invalid_query')
      expect(detailsOf(error)).toEqual({ field: 'input' })
    })

    it('should refuse a recipient that is not a string, naming the reason like any other refusal', async () => {
      const { service } = await build()

      const error = await failure(service.sendTest(input({ to: [TO] })))

      expect(error.code).toBe('notification.email_invalid_recipient')
      expect(detailsOf(error)).toEqual({ reason: 'not_a_single_mailbox' })
    })

    it('should read each field of the input once', async () => {
      const { service } = await build()
      const reads: string[] = []
      const watched = new Proxy(input(), {
        get(target, key, receiver): unknown {
          reads.push(String(key))
          return Reflect.get(target, key, receiver)
        }
      })

      await service.sendTest(watched)

      expect([...reads].sort()).toEqual(
        ['actorUserId', 'key', 'locale', 'tenantId', 'to', 'variables'].sort()
      )
    })

    it('should refuse an input that is not an object', async () => {
      const { service } = await build()

      expect((await failure(service.sendTest(undefined as never))).code).toBe(
        'notification.invalid_query'
      )
    })
  })

  describe('a send', () => {
    it('should send once with the test prefix and answer the message id', async () => {
      const { service } = await build()

      const result = await service.sendTest(input())

      expect(result).toStrictEqual({ messageId: 'm1' })
      expect(relay.send).toHaveBeenCalledTimes(1)
      expect(relay.send.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({ to: TO, subject: '[TEST] Welcome Jane' })
      )
    })

    it('should not remove a prefix the template already carries', async () => {
      const { service } = await build()

      await service.sendTest(input({ key: 'already', variables: undefined }))

      expect(relay.send.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({ subject: '[TEST] [TEST] Already' })
      )
    })

    it('should write one audit entry with the administrator, the template and the test mark', async () => {
      const { service, created } = await build()

      await service.sendTest(input())

      const [entry, ...rest] = created
      expect(rest).toEqual([])
      expect(entry).toEqual(
        expect.objectContaining({
          tenantId: 'acme',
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

    it('should audit a failed send with the same mark and administrator', async () => {
      relay.send.mockRejectedValueOnce(new Error('relay down'))
      const { service, created } = await build()

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.email_send_failed')
      expect(created).toEqual([
        expect.objectContaining({
          verb: 'failed',
          userId: 'admin_1',
          purpose: 'welcome',
          metadata: { isTest: true }
        })
      ])
    })

    it('should write the audit entry in the tenant given', async () => {
      const { service, created } = await build()

      await service.sendTest(input({ tenantId: 'globex' }))

      expect(created[0]?.tenantId).toBe('globex')
    })
  })

  describe('the cooldown', () => {
    it('should take the slot for the cooldown, keyed without the address, the tenant or the actor', async () => {
      const store = new InMemoryTestSendThrottle({ now: () => NOW })
      const { service } = await build({ testSend: { store, cooldownSeconds: 30 } })
      const acquire = jest.spyOn(store, 'tryAcquire')

      await service.sendTest(input())

      const [key, ttl] = acquire.mock.calls[0] ?? []
      expect(key).toBe(testSendKey('acme', 'admin_1'))
      expect(ttl).toBe(30)
      expect(key).not.toContain('acme')
      expect(key).not.toContain('admin_1')
      expect(key).not.toContain('jane')
    })

    it('should reject a second send inside the cooldown with the retry-after, and render nothing', async () => {
      const { service, renderer } = await build()
      await service.sendTest(input())
      relay.send.mockClear()
      const render = jest.spyOn(renderer, 'render')

      const error = await failure(service.sendTest(input({ to: 'other@acme.com' })))

      expect(error.code).toBe('notification.test_send_cooldown_active')
      expect(detailsOf(error)).toEqual({ retryAfterSeconds: 60 })
      expect(render).not.toHaveBeenCalled()
      expect(relay.send).not.toHaveBeenCalled()
    })

    it('should report the configured cooldown as the retry-after', async () => {
      const { service } = await build({
        testSend: { store: new InMemoryTestSendThrottle(), cooldownSeconds: 5 }
      })
      await service.sendTest(input())

      expect(detailsOf(await failure(service.sendTest(input())))).toEqual({ retryAfterSeconds: 5 })
    })

    describe('retry-after', () => {
      const clock = { now: 1_000_000 }
      const timed = (): InMemoryTestSendThrottle =>
        new InMemoryTestSendThrottle({ now: () => clock.now })

      beforeEach(() => {
        clock.now = 1_000_000
      })

      it('should report the time left of the slot, not the whole cooldown', async () => {
        const { service } = await build({ testSend: { store: timed(), cooldownSeconds: 60 } })
        await service.sendTest(input())
        clock.now += 20_000

        expect(detailsOf(await failure(service.sendTest(input())))).toEqual({
          retryAfterSeconds: 40
        })
      })

      it('should report the last second of the slot as one second', async () => {
        const { service } = await build({ testSend: { store: timed(), cooldownSeconds: 60 } })
        await service.sendTest(input())
        clock.now += 59_000

        expect(detailsOf(await failure(service.sendTest(input())))).toEqual({
          retryAfterSeconds: 1
        })
      })

      it.each([
        ['a store that cannot say', undefined],
        ['a store that throws', () => Promise.reject(new Error('gone'))],
        ['a store that answers nothing', () => Promise.resolve(null)],
        ['an answer of zero', () => Promise.resolve(0)],
        ['a negative answer', () => Promise.resolve(-1)],
        ['infinity', () => Promise.resolve(Number.POSITIVE_INFINITY)],
        ['a fraction', () => Promise.resolve(1.5)],
        ['more than the cooldown', () => Promise.resolve(61)],
        ['not a number', () => Promise.resolve(Number.NaN)],
        ['text', () => Promise.resolve('5' as never)]
      ])('should report the configured cooldown for %s', async (_name, remaining) => {
        const store = timed()
        const held: ITestSendThrottle = {
          tryAcquire: (key, ttl) => store.tryAcquire(key, ttl),
          release: (key, token) => store.release(key, token),
          ...(remaining === undefined ? {} : { remainingSeconds: remaining })
        }
        const { service } = await build({ testSend: { store: held, cooldownSeconds: 60 } })
        await service.sendTest(input())
        clock.now += 20_000

        expect(detailsOf(await failure(service.sendTest(input())))).toEqual({
          retryAfterSeconds: 60
        })
      })
    })

    it('should not cut a test send of the same address by another administrator, or another tenant', async () => {
      const { service } = await build()
      await service.sendTest(input())

      await service.sendTest(input({ actorUserId: 'admin_2' }))
      await service.sendTest(input({ tenantId: 'globex' }))

      expect(relay.send).toHaveBeenCalledTimes(3)
    })

    it('should not mistake ("a:b","c") for ("a","b:c")', async () => {
      const { service } = await build()
      await service.sendTest(input({ tenantId: 'a:b', actorUserId: 'c' }))

      await service.sendTest(input({ tenantId: 'a', actorUserId: 'b:c' }))

      expect(relay.send).toHaveBeenCalledTimes(2)
    })

    it('should let the same administrator send again once the cooldown has passed', async () => {
      const { service, clock } = await build()
      await service.sendTest(input())
      clock.now += 60_000

      await service.sendTest(input())

      expect(relay.send).toHaveBeenCalledTimes(2)
    })

    it('should let a concurrent pair send one', async () => {
      const { service } = await build()

      const results = await Promise.allSettled([
        service.sendTest(input()),
        service.sendTest(input())
      ])

      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(relay.send).toHaveBeenCalledTimes(1)
    })
  })

  describe('the variables of a send', () => {
    it('should render a dotted variable as a nested path', async () => {
      const { service } = await build()

      await service.sendTest(input({ key: 'nested', variables: { 'user.name': 'Jane' } }))

      expect(relay.send).toHaveBeenCalledWith(
        expect.objectContaining({ subject: '[TEST] Hi Jane', html: '<p>Jane</p>' })
      )
    })
  })

  describe('giving the slot back', () => {
    it('should release it when the template does not exist, and let the next send through', async () => {
      const { service, throttle } = await build()
      const release = jest.spyOn(throttle, 'release')

      const error = await failure(service.sendTest(input({ key: 'missing' })))

      expect(error.code).toBe('notification.template_not_found')
      expect(release).toHaveBeenCalledTimes(1)
      expect(error.getStatus()).toBe(404)
      expect(detailsOf(error)).toMatchObject({ template: 'missing' })
      expect(error.cause).toBeInstanceOf(Error)
      expect((error.cause as Error).name).toBe('NotificationException')
      await service.sendTest(input())
      expect(relay.send).toHaveBeenCalledTimes(1)
    })

    it('should answer 404 for a missing template that carries no details', async () => {
      const { service, email } = await build()
      jest
        .spyOn(email(), 'sendTemplate')
        .mockRejectedValueOnce(new NotificationException('TEMPLATE_NOT_FOUND'))

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.template_not_found')
      expect(error.getStatus()).toBe(404)
    })

    it('should release it when the template cannot be rendered', async () => {
      const { service, throttle, renderer } = await build()
      jest.spyOn(renderer, 'render').mockRejectedValueOnce(new Error('broken template'))
      const release = jest.spyOn(throttle, 'release')

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.template_render_failed')
      expect(release).toHaveBeenCalledTimes(1)
    })

    it('should release it when the renderer returns a body that is not text, and let the next send through', async () => {
      const { service, throttle, renderer } = await build()
      jest.spyOn(renderer, 'render').mockResolvedValueOnce({ subject: 's', html: notText() })
      const release = jest.spyOn(throttle, 'release')

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.email_missing_body')
      expect(release).toHaveBeenCalledTimes(1)
      expect(relay.send).not.toHaveBeenCalled()
      await service.sendTest(input())
      expect(relay.send).toHaveBeenCalledTimes(1)
    })

    it('should release it when the provider reports it is not configured at send time', async () => {
      const { service, throttle } = await build()
      jest.spyOn(relay, 'isConfigured').mockReturnValueOnce(false)
      const release = jest.spyOn(throttle, 'release')

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.email_provider_not_configured')
      expect(release).toHaveBeenCalledTimes(1)
      expect(relay.send).not.toHaveBeenCalled()
      await service.sendTest(input())
      expect(relay.send).toHaveBeenCalledTimes(1)
    })

    it('should give the original refusal when the release itself fails', async () => {
      const { service, throttle } = await build()
      jest.spyOn(throttle, 'release').mockRejectedValue(new Error('redis down'))

      const error = await failure(service.sendTest(input({ key: 'missing' })))

      expect(error.code).toBe('notification.template_not_found')
    })

    it('should keep the slot when the provider fails, since the outcome is not known', async () => {
      relay.send.mockRejectedValueOnce(new Error('relay down'))
      const { service, throttle } = await build()
      const release = jest.spyOn(throttle, 'release')
      await failure(service.sendTest(input()))

      const error = await failure(service.sendTest(input()))

      expect(release).not.toHaveBeenCalled()
      expect(error.code).toBe('notification.test_send_cooldown_active')
    })

    it('should answer test_send_timed_out and keep the slot when the relay call is in flight at the time', async () => {
      relay.send.mockImplementationOnce(never)
      const { service, throttle } = await build({ timeoutMs: 50 })
      const release = jest.spyOn(throttle, 'release')

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.test_send_timed_out')
      expect(release).not.toHaveBeenCalled()
      expect((await failure(service.sendTest(input()))).code).toBe(
        'notification.test_send_cooldown_active'
      )
    })
  })

  describe('without an e-mail channel', () => {
    it('should answer email_provider_not_configured and take no slot', async () => {
      const { service, throttle } = await build({}, { withoutEmail: true })
      const acquire = jest.spyOn(throttle, 'tryAcquire')

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.email_provider_not_configured')
      expect(acquire).not.toHaveBeenCalled()
    })
  })

  describe('a throttle that answers with something else than a token or null', () => {
    it.each<[string, unknown]>([
      ['an empty string', ''],
      ['a number', 7],
      ['undefined', undefined],
      ['true', true]
    ])('should answer store_unavailable for %s, and send nothing', async (_label, answer) => {
      const throttle = { tryAcquire: jest.fn().mockResolvedValue(answer), release: jest.fn() }
      const { service } = await build({}, { throttle })

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.store_unavailable')
      expect(detailsOf(error)).toEqual({ reason: 'invalid_answer', store: 'test_send_throttle' })
      expect(relay.send).not.toHaveBeenCalled()
    })
  })

  describe('a store that does not answer', () => {
    it('should answer store_unavailable, with the cause, when the throttle throws, and send nothing', async () => {
      const throttle = {
        tryAcquire: jest.fn().mockRejectedValue(new Error('redis down')),
        release: jest.fn()
      }
      const { service } = await build({}, { throttle })

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.store_unavailable')
      expect(error.cause).toMatchObject({ message: 'redis down' })
      expect(relay.send).not.toHaveBeenCalled()
    })

    it('should answer store_unavailable when the throttle does not answer in time', async () => {
      const throttle = { tryAcquire: jest.fn(never), release: jest.fn() }
      const { service } = await build({ timeoutMs: 50 }, { throttle })

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.store_unavailable')
      expect(relay.send).not.toHaveBeenCalled()
    })

    it('should answer test_send_timed_out when the log store does not answer after the relay took the mail, keeping the slot', async () => {
      const repository = new InMemoryNotificationLogRepository({ now: () => NOW })
      jest.spyOn(repository, 'create').mockImplementation(never)
      const { service, throttle } = await build({ timeoutMs: 50 }, { repository })
      const release = jest.spyOn(throttle, 'release')

      const error = await failure(service.sendTest(input()))

      expect(error.code).toBe('notification.test_send_timed_out')
      expect(release).not.toHaveBeenCalled()
    })

    it('should dispatch nothing for a render that outlasts the time, and give the slot back', async () => {
      const { service, renderer, created } = await build({ timeoutMs: 50 })
      const render = renderer.render.bind(renderer)
      const slow = jest.spyOn(renderer, 'render').mockImplementation(async (name, data, locale) => {
        await new Promise((resolve) => setTimeout(resolve, 120))
        return render(name, data, locale)
      })

      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
      const sending = failure(service.sendTest(input()))
      await jest.advanceTimersByTimeAsync(150)
      const error = await sending
      jest.useRealTimers()

      expect(error.code).toBe('notification.store_unavailable')
      expect(relay.send).not.toHaveBeenCalled()
      expect(created).toHaveLength(0)
      slow.mockRestore()
      expect((await service.sendTest(input())).messageId).toBe('m1')
    })

    it('should send nothing when the throttle answers after the time is up', async () => {
      const slow = new InMemoryTestSendThrottle({ now: () => NOW })
      const original = slow.tryAcquire.bind(slow)
      jest.spyOn(slow, 'tryAcquire').mockImplementation(async (key, ttl) => {
        await new Promise((resolve) => setTimeout(resolve, 120))
        return original(key, ttl)
      })
      const { service } = await build({ timeoutMs: 50 }, { throttle: slow })

      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
      const sending = failure(service.sendTest(input()))
      await jest.advanceTimersByTimeAsync(150)
      const error = await sending
      jest.useRealTimers()

      expect(error.code).toBe('notification.store_unavailable')
      expect(relay.send).not.toHaveBeenCalled()
    })

    it('should give back a slot that was granted after the time ran out, and let the next send through', async () => {
      const late = new InMemoryTestSendThrottle({ now: () => NOW })
      const original = late.tryAcquire.bind(late)
      let isSlow = true
      jest.spyOn(late, 'tryAcquire').mockImplementation(async (key, ttl) => {
        if (isSlow) {
          await new Promise((resolve) => setTimeout(resolve, 120))
        }
        return original(key, ttl)
      })
      const release = jest.spyOn(late, 'release')
      const { service } = await build({ timeoutMs: 50 }, { throttle: late })

      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
      const sending = failure(service.sendTest(input()))
      await jest.advanceTimersByTimeAsync(150)
      const error = await sending
      jest.useRealTimers()
      isSlow = false

      expect(error.code).toBe('notification.store_unavailable')
      expect(release).toHaveBeenCalledTimes(1)
      expect((await service.sendTest(input())).messageId).toBe('m1')
    })
  })

  describe('describeConfig', () => {
    it('should answer the cooldown, and null when test sends are off', async () => {
      const { service } = await build({
        testSend: { store: new InMemoryTestSendThrottle(), cooldownSeconds: 45 }
      })
      const off = await build({}, { withoutTestSend: true })

      expect((await service.describeConfig()).testSendCooldownSeconds).toBe(45)
      expect((await off.service.describeConfig()).testSendCooldownSeconds).toBeNull()
    })
  })
})
