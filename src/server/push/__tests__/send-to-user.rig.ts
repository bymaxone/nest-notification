/**
 * @fileoverview The module, the provider and the registry `PushService.sendToUser` is tested through.
 * @layer test
 */

import { Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import type { PushFailureReason } from '../../../shared/types/push.types'
import { BymaxNotificationModule } from '../../bymax-notification.module'
import type { NotificationLogEntry } from '../../interfaces/notification-log-repository.interface'
import type { BymaxNotificationModuleOptions } from '../../interfaces/notification-module-options.interface'
import type { IPushDeviceStore, PushDevice } from '../../interfaces/push-device-store.interface'
import type { IPushProvider, PushSendOptions } from '../../interfaces/push-provider.interface'
import { InMemoryNotificationPreferenceStore } from '../../preferences/in-memory-preference.store'
import { PushService } from '../../services/push.service'
import { InMemoryPushDeviceStore } from '../in-memory-push-device.store'

export const SECRET = 'k'.repeat(32)
export const TOKEN_A = 'planted-token-aaaaaaaaaaaa'
export const TOKEN_B = 'planted-token-bbbbbbbbbbbb'
export const TOKEN_C = 'planted-token-cccccccccccc'
export const SCOPE = { tenantId: 't', userId: 'u' }
export const MESSAGE = { title: 'Hello', body: 'World' }

export const REASONS: readonly PushFailureReason[] = [
  'token_unregistered',
  'token_invalid',
  'message_too_big',
  'rate_limited',
  'provider_unavailable',
  'credentials',
  'unknown'
]

export const device = (token: string, lastSeenAt = 1): PushDevice => ({
  tenantId: 't',
  userId: 'u',
  token,
  platform: 'android',
  registeredAt: 1,
  lastSeenAt
})

export interface Rig {
  push: PushService
  store: IPushDeviceStore
  sent: PushSendOptions[]
  audit: NotificationLogEntry[]
  warn: jest.SpyInstance
}

export interface RigOptions {
  /** The reason the provider gives a token, by token; a token not named is accepted. */
  reasons?: Record<string, PushFailureReason | 'error'>
  throws?: boolean
  store?: IPushDeviceStore
  devices?: boolean
  auditFails?: (entry: NotificationLogEntry) => boolean
  preferences?: boolean
  /** The preference store of the module, so a case can have it answer in its own way. */
  preferenceStore?: InMemoryNotificationPreferenceStore
  /** Makes the provider's answer plant a property on `Object.prototype` when its token is read. */
  plants?: boolean
  /** Makes the sink that records a removal plant a property on `Object.prototype`. */
  plantsAtRemoval?: boolean
}

export const fakeProvider = (options: RigOptions, sent: PushSendOptions[]): IPushProvider => {
  const reasons = new Map(Object.entries(options.reasons ?? {}))
  return {
    name: 'fake',
    isConfigured: () => true,
    send: async (message): Promise<never> => {
      sent.push(message)
      if (options.throws) {
        throw new Error('provider said no')
      }
      return {
        results: [message.tokens].flat().map((token) => {
          const reason = reasons.get(token)
          if (reason === undefined) {
            return {
              get token(): string {
                if (options.plants) {
                  Reflect.set(Object.prototype, 'plantedByProvider', 1)
                }
                return token
              },
              messageId: 'm'
            }
          }
          return reason === 'error' ? { token, error: 'boom' } : { token, reason, retryable: false }
        })
        // Deliberately outside `PushSendResult` (a `token` getter that plants a property, an `error`
        // row): the service must cope with what a provider hands back, so the answer is cast.
      } as never
    }
  }
}

export const moduleOptions = (
  options: RigOptions,
  store: IPushDeviceStore,
  provider: IPushProvider,
  audit: NotificationLogEntry[]
): BymaxNotificationModuleOptions => ({
  push: {
    provider,
    ...(options.devices === false ? {} : { devices: { store, idSecret: SECRET } })
  },
  audit: {
    repository: {
      name: 'recorder',
      create: async (entry): Promise<void> => {
        if (options.auditFails?.(entry)) {
          throw new Error('audit sink down')
        }
        if (options.plantsAtRemoval && entry.verb === 'push_device_unregistered') {
          Reflect.set(Object.prototype, 'plantedByAudit', 1)
        }
        audit.push(entry)
      }
    }
  },
  ...(options.preferences
    ? {
        preferences: {
          store: options.preferenceStore ?? new InMemoryNotificationPreferenceStore(),
          events: [
            { key: 'news', channels: ['push'], defaults: { push: false } },
            { key: 'alerts', channels: ['push'], defaults: { push: true } }
          ]
        }
      }
    : {})
})

export const rig = async (options: RigOptions = {}): Promise<Rig> => {
  const store = options.store ?? new InMemoryPushDeviceStore()
  for (const token of [TOKEN_A, TOKEN_B, TOKEN_C]) {
    await store.upsert(device(token), 10)
  }
  const sent: PushSendOptions[] = []
  const audit: NotificationLogEntry[] = []
  const module = moduleOptions(options, store, fakeProvider(options, sent), audit)
  const moduleRef = await Test.createTestingModule({
    imports: [BymaxNotificationModule.forRoot(module)]
  }).compile()
  return {
    push: moduleRef.get(PushService),
    store,
    sent,
    audit,
    warn: jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  }
}
