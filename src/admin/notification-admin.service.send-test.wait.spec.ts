/**
 * @fileoverview Holds the refusal of a second test send to answer inside the deadline: a store
 * that never says how long is left, or says it late or by failing, gives the configured cooldown,
 * and the wait leaves no timer and no unhandled rejection behind.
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
import type { IEmailProvider } from '@bymax-one/nest-notification'

import { BymaxNotificationAdminModule } from './bymax-notification-admin.module'
import { NotificationAdminService } from './notification-admin.service'
import type { NotificationAdminOptions } from './admin.types'
import { InMemoryTestSendThrottle } from './in-memory-test-send-throttle'
import type { ITestSendThrottle } from './test-send-throttle'

const relay = {
  name: 'relay',
  isConfigured: (): boolean => true,
  send: jest.fn(async (_message: unknown) => ({ messageId: 'm1' }))
} satisfies IEmailProvider

const never = (): Promise<never> => new Promise<never>(() => undefined)

async function build(
  admin: NotificationAdminOptions
): Promise<{ service: NotificationAdminService }> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      BymaxNotificationModule.forRoot({
        email: {
          provider: relay,
          defaultFrom: 'Acme <noreply@acme.com>',
          templateRenderer: new DefaultTemplateRenderer({
            templates: {
              'welcome::en': { subject: 'Welcome {{name}}', html: '<p>Hi {{name}}</p>' }
            }
          })
        },
        otp: { storage: new InMemoryOtpStorage(), resendCooldownSeconds: 0 },
        audit: { repository: new InMemoryNotificationLogRepository() }
      }),
      BymaxNotificationAdminModule.forRoot(admin)
    ]
  }).compile()
  return { service: moduleRef.get(NotificationAdminService) }
}

const input = (): Parameters<NotificationAdminService['sendTest']>[0] =>
  ({
    tenantId: 'acme',
    actorUserId: 'admin_1',
    to: 'jane@acme.com',
    key: 'welcome',
    variables: { name: 'Jane' }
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

describe('NotificationAdminService.sendTest, the wait for the time left', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    relay.send.mockImplementation(async () => ({ messageId: 'm1' }))
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('should answer the cooldown refusal inside the deadline when the store never says how long is left', async () => {
    const store = new InMemoryTestSendThrottle()
    const hung: ITestSendThrottle = {
      tryAcquire: (key, ttl) => store.tryAcquire(key, ttl),
      release: (key, token) => store.release(key, token),
      remainingSeconds: never
    }
    const { service } = await build({
      timeoutMs: 200,
      testSend: { store: hung, cooldownSeconds: 60 }
    })
    await service.sendTest(input())
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })

    const refusal = failure(service.sendTest(input()))
    await jest.advanceTimersByTimeAsync(200)
    const error = await refusal

    expect(error.code).toBe('notification.test_send_cooldown_active')
    expect(detailsOf(error)).toEqual({ retryAfterSeconds: 60 })
  })

  it('should answer the cooldown when the store says how long is left only after the time is up', async () => {
    const store = new InMemoryTestSendThrottle()
    const late: ITestSendThrottle = {
      tryAcquire: (key, ttl) => store.tryAcquire(key, ttl),
      release: (key, token) => store.release(key, token),
      remainingSeconds: () => new Promise((resolve) => setTimeout(() => resolve(7), 300))
    }
    const { service } = await build({
      timeoutMs: 100,
      testSend: { store: late, cooldownSeconds: 60 }
    })
    await service.sendTest(input())
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })

    const refusal = failure(service.sendTest(input()))
    await jest.advanceTimersByTimeAsync(100)
    const error = await refusal

    expect(error.code).toBe('notification.test_send_cooldown_active')
    expect(detailsOf(error)).toEqual({ retryAfterSeconds: 60 })
  })

  describe('the wait for the time left', () => {
    const held = (remaining: ITestSendThrottle['remainingSeconds']): ITestSendThrottle => {
      const store = new InMemoryTestSendThrottle()
      return {
        tryAcquire: (key, ttl) => store.tryAcquire(key, ttl),
        release: (key, token) => store.release(key, token),
        ...(remaining === undefined ? {} : { remainingSeconds: remaining })
      }
    }
    const timers = (): number =>
      process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it('should leave no timer behind when the store answers in time', async () => {
      const { service } = await build({
        timeoutMs: 5000,
        testSend: { store: held(async () => 40), cooldownSeconds: 60 }
      })
      await service.sendTest(input())
      const before = timers()

      const error = await failure(service.sendTest(input()))

      expect(detailsOf(error)).toEqual({ retryAfterSeconds: 40 })
      expect(timers()).toBe(before)
    })

    it('should absorb an answer that fails after the cut', async () => {
      const unhandled: unknown[] = []
      const seen = (reason: unknown): void => {
        unhandled.push(reason)
      }
      process.on('unhandledRejection', seen)
      try {
        const late = (): Promise<number> =>
          new Promise((_resolve, reject) => setTimeout(() => reject(new Error('gone')), 120))
        const { service } = await build({
          timeoutMs: 60,
          testSend: { store: held(late), cooldownSeconds: 60 }
        })
        await service.sendTest(input())
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })

        const refusal = failure(service.sendTest(input()))
        await jest.advanceTimersByTimeAsync(250)
        const error = await refusal

        expect(detailsOf(error)).toEqual({ retryAfterSeconds: 60 })
        expect(unhandled).toEqual([])
      } finally {
        process.off('unhandledRejection', seen)
      }
    })

    it('should still ask the store when one millisecond of wait is left', async () => {
      const remaining = jest.fn(async () => 5)
      const clock = { now: 1_000_000 }
      jest.spyOn(Date, 'now').mockImplementation(() => clock.now)
      const store = held(remaining)
      const acquire = store.tryAcquire.bind(store)
      store.tryAcquire = async (key, ttl) => {
        const answer = await acquire(key, ttl)
        clock.now += answer === null ? 97 : 0
        return answer
      }
      const { service } = await build({ timeoutMs: 100, testSend: { store, cooldownSeconds: 60 } })
      await service.sendTest(input())

      const error = await failure(service.sendTest(input()))

      expect(remaining).toHaveBeenCalledTimes(1)
      expect(detailsOf(error)).toEqual({ retryAfterSeconds: 5 })
    })

    it('should answer the cooldown without a timer or a question when no time is left', async () => {
      const remaining = jest.fn(async () => 5)
      const clock = { now: 1_000_000 }
      jest.spyOn(Date, 'now').mockImplementation(() => clock.now)
      const store = held(remaining)
      const acquire = store.tryAcquire.bind(store)
      store.tryAcquire = async (key, ttl) => {
        const answer = await acquire(key, ttl)
        clock.now += answer === null ? 99 : 0
        return answer
      }
      const { service } = await build({ timeoutMs: 100, testSend: { store, cooldownSeconds: 60 } })
      await service.sendTest(input())
      const delays: unknown[] = []
      const real = globalThis.setTimeout
      jest.spyOn(globalThis, 'setTimeout').mockImplementation(((
        handler: () => void,
        delay?: number
      ) => {
        delays.push(delay)
        return real(handler, delay)
      }) as never)

      const error = await failure(service.sendTest(input()))

      expect(detailsOf(error)).toEqual({ retryAfterSeconds: 60 })
      expect(remaining).not.toHaveBeenCalled()
      expect(delays).toEqual([100])
    })

    it('should never ask a timer for more than a timer can hold', async () => {
      const delays: number[] = []
      const real = globalThis.setTimeout
      const { service } = await build({
        timeoutMs: 2_147_483_647,
        testSend: { store: held(async () => 40), cooldownSeconds: 60 }
      })
      await service.sendTest(input())
      jest.spyOn(globalThis, 'setTimeout').mockImplementation(((
        handler: () => void,
        delay?: number
      ) => {
        delays.push(delay ?? 0)
        return real(handler, delay)
      }) as never)

      await failure(service.sendTest(input()))

      expect(delays.length).toBeGreaterThan(0)
      expect(Math.max(...delays)).toBeLessThanOrEqual(2_147_483_647)
      expect(delays.every((delay) => Number.isInteger(delay) && delay > 0)).toBe(true)
    })
  })
})
