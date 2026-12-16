/**
 * @fileoverview Holds PushService to writing `durationMs` on the audit entry of a send that reached
 * the provider and `errorCode` on the entry of one that failed, and to never writing either where it
 * does not apply.
 * @layer application
 */

import { performance } from 'node:perf_hooks'

import type { ResolvedNotificationOptions } from '../config/resolved-options'
import type {
  INotificationLogRepository,
  NotificationLogEntry
} from '../interfaces/notification-log-repository.interface'
import type {
  IPushProvider,
  PushSendOptions,
  PushSendResult,
  PushTokenResult
} from '../interfaces/push-provider.interface'

import { PushService } from './push.service'

const options: ResolvedNotificationOptions = {
  global: { redisNamespace: 'notification', defaultLocale: 'en' },
  audit: { swallowErrors: true, maskRecipient: (recipient: string): string => recipient },
  push: {}
}

const message = { tenantId: 'tenant_a', tokens: ['ExponentPushToken[a]'], title: 't', body: 'b' }

function recorder(): { audit: INotificationLogRepository; entries: NotificationLogEntry[] } {
  const entries: NotificationLogEntry[] = []
  return {
    entries,
    audit: {
      name: 'audit',
      create: async (entry: NotificationLogEntry): Promise<void> => {
        entries.push(entry)
      }
    }
  }
}

/** A provider that answers every token with the same outcome, as `IPushProvider.send` may. */
const answering = (outcome: Omit<PushTokenResult, 'token'>): IPushProvider => ({
  name: 'expo',
  isConfigured: () => true,
  send: async (send: PushSendOptions): Promise<PushSendResult> => ({
    results: [send.tokens].flat().map((token) => ({ token, ...outcome }))
  })
})

const throwing = (): IPushProvider => ({
  name: 'expo',
  isConfigured: () => true,
  send: () => Promise.reject(new Error('provider text'))
})

/** The provider call starts at 100 ms and ends at 142.9 ms. */
const clockAt = (): jest.SpyInstance =>
  jest.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValue(142.9)

describe('PushService audit entry timing', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('records the whole milliseconds the provider took on a sent entry, and no error code', async () => {
    const { audit, entries } = recorder()
    clockAt()

    await new PushService(options, answering({ messageId: 'm1' }), audit).send(message)

    expect(entries[0]?.verb).toBe('sent')
    expect(entries[0]?.durationMs).toBe(42)
    expect(entries[0] && 'errorCode' in entries[0]).toBe(false)
  })

  it('records the duration and the library error code when every token failed', async () => {
    const { audit, entries } = recorder()
    clockAt()

    await new PushService(
      options,
      answering({ reason: 'credentials', retryable: false }),
      audit
    ).send(message)

    expect(entries[0]).toMatchObject({
      verb: 'failed',
      durationMs: 42,
      errorCode: 'notification.push_send_failed'
    })
  })

  it('records both when the provider threw', async () => {
    const { audit, entries } = recorder()
    clockAt()

    await new PushService(options, throwing(), audit).send(message).catch(() => undefined)

    expect(entries[0]).toMatchObject({
      verb: 'failed',
      durationMs: 42,
      errorCode: 'notification.push_send_failed'
    })
    expect(JSON.stringify(entries[0])).not.toContain('provider text')
  })

  it('records no error code on a send that some token survived', async () => {
    const { audit, entries } = recorder()
    const mixed: IPushProvider = {
      name: 'expo',
      isConfigured: () => true,
      send: async (send: PushSendOptions): Promise<PushSendResult> => ({
        results: [send.tokens]
          .flat()
          .map((token, index): PushTokenResult =>
            index === 0
              ? { token, messageId: 'm' }
              : { token, reason: 'credentials', retryable: false }
          )
      })
    }

    await new PushService(options, mixed, audit).send({
      ...message,
      tokens: ['ExponentPushToken[a]', 'ExponentPushToken[b]']
    })

    expect(entries[0]?.verb).toBe('sent')
    expect(entries[0] && 'errorCode' in entries[0]).toBe(false)
  })

  it('records no duration on a send where no token could reach the provider', async () => {
    const { audit, entries } = recorder()

    await new PushService(options, answering({ messageId: 'm' }), audit).send({
      ...message,
      tokens: ['']
    })

    expect(entries.every((entry) => !('durationMs' in entry))).toBe(true)
  })
})
