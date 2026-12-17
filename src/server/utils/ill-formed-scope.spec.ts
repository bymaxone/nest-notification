/**
 * @fileoverview An identifier that is ill-formed, or that the audit log would rewrite, is refused by
 * every caller that keys by it, and the replacement character it would be encoded as stays an
 * identifier of its own.
 * @layer test
 */

import { resolveOptions } from '../config/resolved-options'
import type { INotificationLogRepository } from '../interfaces/notification-log-repository.interface'
import type { OtpEntry } from '../interfaces/otp-storage.interface'
import { InMemoryInboxStore } from '../inbox/in-memory-inbox.store'
import { InboxService } from '../inbox/inbox.service'
import { InMemoryNotificationPreferenceStore } from '../preferences/in-memory-preference.store'
import { RedisNotificationPreferenceStore } from '../preferences/redis-preference.store'
import { RedisDouble } from '../preferences/__tests__/preference-redis.double'
import { InMemoryOtpStorage } from '../providers/in-memory-otp.storage'
import { InMemoryPushDeviceStore } from '../push/in-memory-push-device.store'
import { PushDeviceService } from '../push/push-device.service'
import { RedisPushDeviceStore } from '../push/redis-push-device.store'
import { PushRedisDouble } from '../push/__tests__/push-redis.double'

import { hashTenantRecipient } from './hash'
import { assertIdentifies } from './tenant-scope'

/** Both are written to UTF-8 as {@link REPLACED} is. */
const ILL_FORMED = [
  ['a lone high surrogate', 'id-\ud800', 'is not well-formed UTF-16'],
  ['a lone low surrogate', 'id-\udc00', 'is not well-formed UTF-16'],
  // The audit escaper rewrites these, so an id holding one would reach the trail as another text.
  ['a line separator', 'id-\u2028', 'contains a character the audit log rewrites'],
  ['a paragraph separator', 'id-\u2029', 'contains a character the audit log rewrites'],
  ['a bidirectional override', 'id-\u202e', 'contains a character the audit log rewrites'],
  ['a newline', 'id-\n', 'contains a control character']
] as const
const REPLACED = 'id-\ufffd'
const PAIRED = 'id-\ud83d\ude00'

const REFUSED = {
  error: expect.objectContaining({ code: 'notification.invalid_scope_identifier' })
}

/** The response of the refusal a call ended with, or `null` when it was not refused. */
const refusal = async (call: () => unknown): Promise<unknown> => {
  try {
    await call()
    return null
  } catch (reason) {
    return (reason as { getResponse(): unknown }).getResponse()
  }
}

/** The message of the refusal a call ended with, or `null` when it was not refused. */
const refusalMessage = async (call: () => unknown): Promise<string | null> => {
  try {
    await call()
    return null
  } catch (reason) {
    return (reason as Error).message
  }
}

let options: ReturnType<typeof resolveOptions>

beforeAll(() => {
  options = resolveOptions({
    inbox: { store: new InMemoryInboxStore(), maxItemsPerUser: 10, retentionSeconds: 60 },
    push: {
      provider: {
        name: 'fake',
        isConfigured: () => true,
        send: async () => ({ results: [] }),
        fetchReceipts: async () => []
      },
      devices: {
        store: new InMemoryPushDeviceStore(),
        idSecret: 'k'.repeat(32),
        maxDevicesPerUser: 5
      }
    }
  })
})

const noAudit: INotificationLogRepository = { name: 'none', create: () => Promise.resolve() }

const entry: OtpEntry = {
  code: 'hmac:x',
  attempts: 0,
  maxAttempts: 3,
  expiresAt: Number.MAX_SAFE_INTEGER
}

const device = (userId: string, token: string) => ({
  tenantId: 't',
  userId,
  token,
  platform: 'web' as const,
  registeredAt: 1,
  lastSeenAt: 2
})

describe.each(ILL_FORMED)('an identifier with %s', (_name, bad, reason) => {
  it('should be refused by the shared assertion and by the key hash', async () => {
    expect(await refusal(() => assertIdentifies('Owner', 'userId', bad))).toEqual(REFUSED)
    expect(await refusal(() => hashTenantRecipient(bad, 'r'))).toEqual(REFUSED)
    expect(await refusal(() => hashTenantRecipient('t', bad))).toEqual(REFUSED)
  })

  it('should say what is wrong in a message that carries no value', async () => {
    const message = await refusalMessage(() => assertIdentifies('Owner', 'userId', bad))

    expect(message).toBe(`[Owner] userId ${reason}`)
  })

  it('should be refused by the OTP storage', async () => {
    const storage = new InMemoryOtpStorage()

    expect(await refusal(() => storage.set(bad, 'r', 'login', entry))).toEqual(REFUSED)
    expect(await refusal(() => storage.get('t', bad, 'login'))).toEqual(REFUSED)
  })

  it.each([
    ['in-memory', () => new InMemoryNotificationPreferenceStore()],
    ['Redis', () => new RedisNotificationPreferenceStore({ redisClient: new RedisDouble() })]
  ])('should be refused by the %s preference store', async (_store, make) => {
    expect(await refusal(() => make().get(bad, 'u'))).toEqual(REFUSED)
    expect(await refusal(() => make().get('t', bad))).toEqual(REFUSED)
  })

  it('should be refused by the inbox service', async () => {
    const inbox = new InboxService(options, new InMemoryInboxStore(), noAudit)

    expect(await refusal(() => inbox.list({ tenantId: bad, userId: 'u' }))).toEqual(REFUSED)
    expect(await refusal(() => inbox.countUnread({ tenantId: 't', userId: bad }))).toEqual(REFUSED)
  })

  it('should be refused by the push device service', async () => {
    const service = new PushDeviceService(options, new InMemoryPushDeviceStore(), noAudit)

    expect(await refusal(() => service.listForUser({ tenantId: bad, userId: 'u' }))).toEqual(
      REFUSED
    )
    expect(await refusal(() => service.listForUser({ tenantId: 't', userId: bad }))).toEqual(
      REFUSED
    )
  })

  it.each([
    ['in-memory', () => new InMemoryPushDeviceStore()],
    ['Redis', () => new RedisPushDeviceStore({ redisClient: new PushRedisDouble() })]
  ])('should be refused by the %s push device store', async (_store, make) => {
    const store = make()

    expect(await refusal(() => store.upsert(device(bad, 'a'), 5))).toEqual(REFUSED)
    expect(await refusal(() => store.listByUser(bad, 'u'))).toEqual(REFUSED)
    // A token is a key too: it is not stored, and names no device that is.
    expect(await refusal(() => store.upsert(device('u', bad), 5))).toEqual(REFUSED)
    expect(await refusalMessage(() => store.upsert(device('u', bad), 5))).toContain(' token ')
    await store.upsert(device('u', REPLACED), 5)
    expect(await store.remove('t', 'u', bad)).toBe(false)
    expect(await store.removeMany('t', [bad])).toBe(0)
    expect(await store.countByUser('t', 'u')).toBe(1)
  })
})

describe('the replacement character and a surrogate pair', () => {
  it.each([REPLACED, PAIRED])('should identify', (value) => {
    expect(() => assertIdentifies('Owner', 'userId', value)).not.toThrow()
  })

  it('should keep a key of its own', () => {
    expect(hashTenantRecipient(REPLACED, 'r')).not.toBe(hashTenantRecipient(PAIRED, 'r'))
  })

  it('should be a user and a token of the Redis device store', async () => {
    const store = new RedisPushDeviceStore({ redisClient: new PushRedisDouble() })

    await store.upsert(device(REPLACED, PAIRED), 5)

    expect(await store.countByUser('t', REPLACED)).toBe(1)
    expect(await store.remove('t', REPLACED, PAIRED)).toBe(true)
  })
})
