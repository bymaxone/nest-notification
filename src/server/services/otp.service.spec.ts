/**
 * @fileoverview Pins OtpService generate, verify, consume, resend, getStatus and isConfigured:
 *   cooldown claim and release, expiry and retry timing, email or manual delivery, audit entries
 *   without the code, and the not-configured errors.
 * @layer application
 */

import { NotificationException } from '../errors/notification-exception'
import type {
  INotificationLogRepository,
  NotificationLogEntry
} from '../interfaces/notification-log-repository.interface'
import type { IOtpStorage } from '../interfaces/otp-storage.interface'
import { InMemoryOtpStorage } from '../providers/in-memory-otp.storage'
import { toRetryAfterHeader } from '../utils/cooldown-helpers'

import { OtpService } from './otp.service'

import {
  freezeClockAwayFromCodes,
  emailSendTemplate,
  emailServiceStub,
  makeAudit,
  makeOptions,
  ref
} from './__tests__/otp-service.fixtures'

describe('OtpService.generate', () => {
  let storage: InMemoryOtpStorage
  let audit: jest.Mocked<INotificationLogRepository>

  beforeEach(() => {
    storage = new InMemoryOtpStorage()
    audit = makeAudit()
    emailSendTemplate.mockResolvedValue({ messageId: 'm1' })
  })

  // The cooldown must be claimed atomically BEFORE the OTP is persisted.
  it('should claim the cooldown before persisting and return expiry + cooldown', async () => {
    const service = new OtpService(makeOptions(), storage, audit)
    const acquireSpy = jest.spyOn(storage, 'tryAcquireCooldown')
    const setSpy = jest.spyOn(storage, 'set')

    const result = await service.generate({ ...ref, deliverVia: 'manual' })

    expect(setSpy.mock.invocationCallOrder[0]).toBeGreaterThan(
      acquireSpy.mock.invocationCallOrder[0] as number
    )
    expect(result.cooldownSeconds).toBe(60)
    expect((await storage.get(ref.tenantId, ref.recipient, ref.purpose))?.attempts).toBe(0)
  })

  // `expiresAt` is `now + ttlSeconds * 1000`, and only the ORDER of magnitude was ever checked
  // (that it lies in the future). Divide instead of multiply and a 300-second code expires
  // 0.3 milliseconds after it is minted — every verification fails, every retry mints another,
  // and the flow looks like a delivery problem rather than an arithmetic one. The window is
  // asserted against the configured TTL, with a second of slack for the clock.
  it('should set the expiry a full TTL ahead, in milliseconds', async () => {
    const service = new OtpService(
      makeOptions({
        perPurpose: {
          [ref.purpose]: {
            length: 6,
            codeType: 'numeric',
            ttlSeconds: 300,
            maxAttempts: 5,
            resendCooldownSeconds: 60
          }
        }
      }),
      storage,
      audit
    )
    const before = Date.now()

    const result = await service.generate({ ...ref, deliverVia: 'manual' })

    expect(result.expiresAt).toBeGreaterThanOrEqual(before + 300_000)
    expect(result.expiresAt).toBeLessThanOrEqual(Date.now() + 300_000 + 1_000)
  })

  // The moment the next code may be requested is the moment the cooldown was taken plus the
  // cooldown, in milliseconds. The clock is pinned so each term is told from the other: a TTL of
  // 300 s and a cooldown of 45 s cannot be swapped, divided or added the wrong way round unseen.
  it('should say when a resend becomes available, in epoch milliseconds', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    try {
      const service = new OtpService(
        makeOptions({
          perPurpose: {
            [ref.purpose]: {
              length: 6,
              codeType: 'numeric',
              ttlSeconds: 300,
              maxAttempts: 5,
              resendCooldownSeconds: 45
            }
          }
        }),
        storage,
        audit
      )

      const result = await service.generate({ ...ref, deliverVia: 'manual' })

      expect(result).toEqual({
        expiresAt: 1_700_000_300_000,
        cooldownSeconds: 45,
        resendAvailableAt: 1_700_000_045_000
      })
    } finally {
      now.mockRestore()
    }
  })

  // A second generate inside the cooldown window is rejected with retry hints.
  it('should throw OTP_COOLDOWN_ACTIVE on a second call in the window', async () => {
    const service = new OtpService(makeOptions(), storage, audit)
    await service.generate({ ...ref, deliverVia: 'manual' })

    await expect(service.generate({ ...ref, deliverVia: 'manual' })).rejects.toMatchObject({
      code: 'notification.otp_cooldown_active'
    })
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        verb: 'cooldown_blocked',
        metadata: { remainingSeconds: expect.any(Number) }
      })
    )
  })

  // The cooldown exception must carry retry hints a consumer can turn into a
  // `Retry-After` header / countdown: remainingSeconds, retryAfter, expiresAt.
  it('should enrich OTP_COOLDOWN_ACTIVE with remainingSeconds, retryAfter, and expiresAt', async () => {
    const service = new OtpService(makeOptions(), storage, audit)
    await service.generate({ ...ref, deliverVia: 'manual' })

    expect.assertions(5)
    try {
      await service.generate({ ...ref, deliverVia: 'manual' })
    } catch (error) {
      const body = (
        error as { getResponse: () => { error: { details: Record<string, unknown> } } }
      ).getResponse()
      const details = body.error.details
      expect(typeof details.remainingSeconds).toBe('number')
      expect(details.remainingSeconds as number).toBeGreaterThan(0)
      expect(details.retryAfter).toBe(toRetryAfterHeader(details.remainingSeconds as number))
      expect(typeof details.expiresAt).toBe('number')
      expect(details.expiresAt as number).toBeGreaterThan(Date.now())
    }
  })

  // The `Retry-After` hint is derived through `toRetryAfterHeader`, which rounds a
  // fractional remaining cooldown UP and clamps it — never the raw `String(...)`
  // of the value. A mocked fractional remainder proves the rounding path.
  it('should derive retryAfter from a fractional remainingSeconds via toRetryAfterHeader', async () => {
    const service = new OtpService(makeOptions(), storage, audit)
    await service.generate({ ...ref, deliverVia: 'manual' })
    jest.spyOn(storage, 'getCooldown').mockResolvedValue(30.4)

    expect.assertions(3)
    try {
      await service.generate({ ...ref, deliverVia: 'manual' })
    } catch (error) {
      const details = (
        error as { getResponse: () => { error: { details: Record<string, unknown> } } }
      ).getResponse().error.details
      expect(details.remainingSeconds).toBe(30.4)
      expect(details.retryAfter).toBe(toRetryAfterHeader(30.4))
      expect(details.retryAfter).toBe('31')
    }
  })

  // A store that reports a value that is not a count of seconds must not reach the caller: JSON
  // would carry `null` for a non-finite number, in the refusal and in the audit entry.
  it.each([Number.POSITIVE_INFINITY, Number.NaN, -3])(
    'should report 0 remaining seconds when the store answers %p',
    async (answer) => {
      const service = new OtpService(makeOptions(), storage, audit)
      await service.generate({ ...ref, deliverVia: 'manual' })
      jest.spyOn(storage, 'getCooldown').mockResolvedValue(answer)

      await expect(service.generate({ ...ref, deliverVia: 'manual' })).rejects.toMatchObject({
        response: { error: { details: { remainingSeconds: 0, retryAfter: '0' } } }
      })
      expect(audit.create).toHaveBeenCalledWith(
        expect.objectContaining({ verb: 'cooldown_blocked', metadata: { remainingSeconds: 0 } })
      )
    }
  )

  it.each([Number.POSITIVE_INFINITY, Number.NaN, -3])(
    'should report 0 cooldown seconds in the status when the store answers %p',
    async (answer) => {
      const service = new OtpService(makeOptions(), storage, audit)
      jest.spyOn(storage, 'getCooldown').mockResolvedValue(answer)

      expect(await service.getStatus(ref)).toStrictEqual({ exists: false, cooldownSeconds: 0 })

      await service.generate({ ...ref, deliverVia: 'manual' })
      expect(await service.getStatus(ref)).toMatchObject({ exists: true, cooldownSeconds: 0 })
    }
  )

  // Email delivery renders the otp_code template with the auto-injected data.
  it('should deliver via email with auto-injected code/expiresInMinutes/purpose', async () => {
    const service = new OtpService(makeOptions(), storage, audit, emailServiceStub)

    await service.generate({
      ...ref,
      deliverVia: 'email',
      emailData: { name: 'Jane' },
      locale: 'en',
      userId: 'u1'
    })

    expect(emailSendTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        template: 'otp_code',
        locale: 'en',
        userId: 'u1',
        data: expect.objectContaining({
          name: 'Jane',
          expiresInMinutes: 10,
          purpose: 'email_verification'
        })
      })
    )
    const code = emailSendTemplate.mock.calls[0]?.[0].data.code
    expect(code).toMatch(/^\d{6}$/)
  })

  // Email delivery without locale/userId must NOT inject those keys into the email
  // input — pins the omission side of the buildOtpEmail conditional spreads against
  // the always-add mutant that would set `locale: undefined` / `userId: undefined`.
  it('should omit locale and userId from the OTP email when not supplied', async () => {
    const service = new OtpService(makeOptions(), storage, audit, emailServiceStub)

    await service.generate({ ...ref, deliverVia: 'email' })

    const sent = emailSendTemplate.mock.calls[0]?.[0] as Record<string, unknown>
    expect('locale' in sent).toBe(false)
    expect('userId' in sent).toBe(false)
  })

  // With no email channel, default delivery resolves to manual (no throw, no email).
  it('should default to manual delivery when no email service is present', async () => {
    const service = new OtpService(makeOptions(), storage, audit)

    await service.generate(ref)

    expect(emailSendTemplate).not.toHaveBeenCalled()
    expect(await storage.getCooldown(ref.tenantId, ref.recipient, ref.purpose)).toBeGreaterThan(0)
  })

  // With an email channel, default delivery resolves to email.
  it('should default to email delivery when an email service is present', async () => {
    const service = new OtpService(makeOptions(), storage, audit, emailServiceStub)

    await service.generate(ref)

    expect(emailSendTemplate).toHaveBeenCalledTimes(1)
  })

  // Requesting email delivery without an email channel fails and cleans up.
  it('should throw OTP_EMAIL_DELIVERY_NOT_CONFIGURED and clean up when email is absent', async () => {
    const service = new OtpService(makeOptions(), storage, audit)

    await expect(service.generate({ ...ref, deliverVia: 'email' })).rejects.toMatchObject({
      code: 'notification.otp_email_delivery_not_configured'
    })
    expect(await storage.get(ref.tenantId, ref.recipient, ref.purpose)).toBeNull()
    expect(await storage.getCooldown(ref.tenantId, ref.recipient, ref.purpose)).toBe(0)
  })

  // A persistence failure (storage.set rejects) must release the cooldown so the
  // recipient is never locked out behind a cooldown with no live OTP, then rethrow.
  it('should release the cooldown and answer OTP_STORAGE_FAILED when persistence fails', async () => {
    const service = new OtpService(makeOptions(), storage, audit)
    jest.spyOn(storage, 'set').mockRejectedValue(new Error('redis set failed'))

    await expect(service.generate({ ...ref, deliverVia: 'manual' })).rejects.toMatchObject({
      code: 'notification.otp_storage_failed'
    })
    expect(await storage.get(ref.tenantId, ref.recipient, ref.purpose)).toBeNull()
    expect(await storage.getCooldown(ref.tenantId, ref.recipient, ref.purpose)).toBe(0)
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({ verb: 'failed', metadata: { errorMessage: 'redis set failed' } })
    )
  })

  // A delivery failure releases the cooldown and deletes the orphan, then rethrows.
  it('should release the cooldown and delete the OTP on delivery failure', async () => {
    emailSendTemplate.mockRejectedValue(new Error('smtp down'))
    const service = new OtpService(makeOptions(), storage, audit, emailServiceStub)

    await expect(service.generate({ ...ref, deliverVia: 'email' })).rejects.toThrow('smtp down')
    expect(await storage.get(ref.tenantId, ref.recipient, ref.purpose)).toBeNull()
    expect(await storage.getCooldown(ref.tenantId, ref.recipient, ref.purpose)).toBe(0)
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({ verb: 'failed', metadata: { errorMessage: 'smtp down' } })
    )
  })

  // A non-Error delivery rejection is stringified for the audit and rethrown as-is.
  it('should stringify a non-Error delivery rejection', async () => {
    emailSendTemplate.mockRejectedValue('boom')
    const service = new OtpService(makeOptions(), storage, audit, emailServiceStub)

    await expect(service.generate({ ...ref, deliverVia: 'email' })).rejects.toBe('boom')
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { errorMessage: 'boom' } })
    )
  })

  // SECURITY: the plaintext code must never appear in any audit entry.
  it('should never place the code in audit metadata', async () => {
    const restoreClock = freezeClockAwayFromCodes()
    const service = new OtpService(makeOptions(), storage, audit)

    await service.generate({ ...ref, deliverVia: 'manual' })
    const realCode = (await storage.get(ref.tenantId, ref.recipient, ref.purpose))?.code as string

    for (const call of audit.create.mock.calls) {
      expect(JSON.stringify(call[0]).includes(realCode)).toBe(false)
    }
    restoreClock()
  })

  // Audit failures are swallowed by default so generate still succeeds.
  it('should swallow audit failures by default', async () => {
    audit.create.mockRejectedValue(new Error('db down'))
    const service = new OtpService(makeOptions(), storage, audit)

    await expect(service.generate({ ...ref, deliverVia: 'manual' })).resolves.toMatchObject({
      cooldownSeconds: 60
    })
  })

  // With swallowErrors:false an audit failure surfaces as AUDIT_LOG_FAILED carrying
  // the underlying error as `Error.cause` — while `details` stays null, because the
  // details object is serialized into the HTTP response and must never expose
  // internal error text to clients.
  it('should rethrow AUDIT_LOG_FAILED with the cause when swallowErrors is false', async () => {
    const auditError = new Error('db down')
    audit.create.mockRejectedValue(auditError)
    const service = new OtpService(makeOptions({}, { swallowErrors: false }), storage, audit)

    expect.assertions(3)
    try {
      await service.generate({ ...ref, deliverVia: 'manual' })
    } catch (error) {
      expect((error as NotificationException).code).toBe('notification.audit_log_failed')
      expect((error as NotificationException).cause).toMatchObject({ message: 'db down' })
      const response = (
        error as { getResponse: () => { error: { details: unknown } } }
      ).getResponse()
      expect(response.error.details).toBeNull()
    }
  })

  // userId is forwarded into the audit entry when present — pins the conditional
  // `userId` spread in the audit-entry builder.
  it('should include userId in the audit entry when provided', async () => {
    const service = new OtpService(makeOptions(), storage, audit)

    await service.generate({ ...ref, deliverVia: 'manual', userId: 'user-42' })

    expect(audit.create).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-42' }))
  })

  // Without userId the audit entry omits the key entirely (no `userId: undefined`).
  it('should omit userId from the audit entry when absent', async () => {
    const service = new OtpService(makeOptions(), storage, audit)

    await service.generate({ ...ref, deliverVia: 'manual' })

    const entry = audit.create.mock.calls[0]?.[0] as NotificationLogEntry
    expect('userId' in entry).toBe(false)
  })

  // With no deliverVia and no email service the default resolves to 'manual':
  // the code persists but no email is attempted (no throw for missing email channel).
  it('should default deliverVia to manual when no email service is configured', async () => {
    const service = new OtpService(makeOptions(), storage, audit)

    await expect(service.generate(ref)).resolves.toMatchObject({ cooldownSeconds: 60 })
    expect(await storage.get(ref.tenantId, ref.recipient, ref.purpose)).not.toBeNull()
  })

  // Per-purpose overrides must drive length, ttl, maxAttempts, and cooldown.
  it('should honour perPurpose overrides', async () => {
    const options = makeOptions({
      perPurpose: {
        password_reset: {
          length: 8,
          codeType: 'alphanumeric',
          ttlSeconds: 300,
          maxAttempts: 3,
          resendCooldownSeconds: 30
        }
      }
    })
    const service = new OtpService(options, storage, audit)

    const result = await service.generate({
      ...ref,
      purpose: 'password_reset',
      deliverVia: 'manual'
    })
    const entry = await storage.get(ref.tenantId, ref.recipient, 'password_reset')

    expect(result.cooldownSeconds).toBe(30)
    expect(entry?.maxAttempts).toBe(3)
    expect(entry?.code).toHaveLength(8)
  })
})

describe('OtpService.verify', () => {
  let storage: InMemoryOtpStorage
  let audit: jest.Mocked<INotificationLogRepository>

  beforeEach(() => {
    storage = new InMemoryOtpStorage()
    audit = makeAudit()
  })

  const seed = async (overrides = {}): Promise<void> => {
    await storage.set(ref.tenantId, ref.recipient, ref.purpose, {
      code: '123456',
      expiresAt: Date.now() + 600_000,
      attempts: 0,
      maxAttempts: 5,
      ...overrides
    })
  }

  // A correct code validates and (by default) marks the entry validated.
  it('should validate a correct code and mark it validated by default', async () => {
    const service = new OtpService(makeOptions(), storage, audit)
    await seed()

    expect(await service.verify({ ...ref, code: '123456' })).toEqual({ valid: true })
    const status = await service.getStatus(ref)
    expect(status.validated).toBe(true)
    expect(audit.create).toHaveBeenCalledWith(expect.objectContaining({ verb: 'verified' }))
  })

  // A missing entry verifies as not_found and audits the reason in metadata.
  it('should return not_found when there is no entry', async () => {
    const service = new OtpService(makeOptions(), storage, audit)

    expect(await service.verify({ ...ref, code: '000000' })).toEqual({
      valid: false,
      reason: 'not_found'
    })
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({ verb: 'failed', metadata: { reason: 'not_found' } })
    )
  })

  // At the attempt ceiling the storage reports max_attempts and audits the reason.
  it('should return max_attempts at the ceiling', async () => {
    const service = new OtpService(makeOptions(), storage, audit)
    await seed({ attempts: 5, maxAttempts: 5 })

    expect(await service.verify({ ...ref, code: '123456' })).toEqual({
      valid: false,
      reason: 'max_attempts'
    })
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        verb: 'max_attempts_exceeded',
        metadata: { reason: 'max_attempts' }
      })
    )
  })

  // A wrong code consumes an attempt, reports the remaining count, and audits the reason.
  it('should return invalid_code with remainingAttempts on a wrong guess', async () => {
    const service = new OtpService(makeOptions(), storage, audit)
    await seed()
    const consumeSpy = jest.spyOn(storage, 'consumeAttempt')

    const result = await service.verify({ ...ref, code: '999999' })

    expect(result).toEqual({ valid: false, reason: 'invalid_code', remainingAttempts: 4 })
    expect(consumeSpy).toHaveBeenCalledTimes(1)
    expect((await storage.get(ref.tenantId, ref.recipient, ref.purpose))?.attempts).toBe(1)
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({ verb: 'failed', metadata: { reason: 'invalid_code' } })
    )
  })

  // With consumeOnVerify the entry and its cooldown are removed on success.
  it('should delete the entry and clear cooldown when consumeOnVerify is true', async () => {
    const service = new OtpService(makeOptions({ consumeOnVerify: true }), storage, audit)
    await storage.tryAcquireCooldown(ref.tenantId, ref.recipient, ref.purpose, 60)
    await seed()

    expect(await service.verify({ ...ref, code: '123456' })).toEqual({ valid: true })
    expect(await storage.get(ref.tenantId, ref.recipient, ref.purpose)).toBeNull()
    expect(await storage.getCooldown(ref.tenantId, ref.recipient, ref.purpose)).toBe(0)
  })
})

describe('OtpService consume / resend / getStatus / isConfigured', () => {
  let storage: InMemoryOtpStorage
  let audit: jest.Mocked<INotificationLogRepository>

  beforeEach(() => {
    storage = new InMemoryOtpStorage()
    audit = makeAudit()
    emailSendTemplate.mockResolvedValue({ messageId: 'm1' })
  })

  // consume removes the entry and cooldown and is idempotent.
  it('should delete the entry and clear cooldown, idempotently', async () => {
    const service = new OtpService(makeOptions(), storage, audit)
    await service.generate({ ...ref, deliverVia: 'manual' })

    await service.consume(ref)
    await service.consume(ref) // idempotent — must not throw

    expect(await storage.get(ref.tenantId, ref.recipient, ref.purpose)).toBeNull()
    expect(await storage.getCooldown(ref.tenantId, ref.recipient, ref.purpose)).toBe(0)
  })

  it('should say when the resend after a resend becomes available', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    try {
      const service = new OtpService(makeOptions(), storage, audit)

      const result = await service.resend({ ...ref, deliverVia: 'manual' })

      expect(result.resendAvailableAt).toBe(1_700_000_000_000 + result.cooldownSeconds * 1000)
    } finally {
      now.mockRestore()
    }
  })

  // resend behaves exactly like generate, issuing a fresh code.
  it('should alias generate from resend', async () => {
    const service = new OtpService(makeOptions(), storage, audit)

    const result = await service.resend({ ...ref, deliverVia: 'manual' })

    expect(result.cooldownSeconds).toBe(60)
    expect(await storage.get(ref.tenantId, ref.recipient, ref.purpose)).not.toBeNull()
  })

  // getStatus reports non-existence with the current cooldown.
  it('should report exists:false when there is no entry', async () => {
    const service = new OtpService(makeOptions(), storage, audit)

    expect(await service.getStatus(ref)).toEqual({ exists: false, cooldownSeconds: 0 })
  })

  // getStatus returns counters but NEVER the plaintext code.
  it('should return a truncated status without the code', async () => {
    const service = new OtpService(makeOptions(), storage, audit)
    await service.generate({ ...ref, deliverVia: 'manual' })

    const status = await service.getStatus(ref)

    expect(status).toMatchObject({ exists: true, attempts: 0, maxAttempts: 5 })
    expect(status).not.toHaveProperty('code')
    expect(status).not.toHaveProperty('validated')
  })

  // isConfigured reflects both channel presence and storage readiness.
  it('should reflect channel presence and storage readiness', () => {
    expect(new OtpService(makeOptions(), storage, audit).isConfigured()).toBe(true)
    expect(new OtpService(makeOptions(null), storage, audit).isConfigured()).toBe(false)

    jest.spyOn(storage, 'isConfigured').mockReturnValue(false)
    expect(new OtpService(makeOptions(), storage, audit).isConfigured()).toBe(false)
  })
})

describe('OtpService not-configured + audit propagation', () => {
  let storage: InMemoryOtpStorage

  beforeEach(() => {
    storage = new InMemoryOtpStorage()
  })

  // Every mutating op fails closed when the OTP channel is absent.
  it('should throw OTP_STORAGE_NOT_CONFIGURED across generate/verify/consume', async () => {
    const service = new OtpService(makeOptions(null), storage, makeAudit())

    await expect(service.generate(ref)).rejects.toMatchObject({
      code: 'notification.otp_storage_not_configured'
    })
    await expect(service.verify({ ...ref, code: '1' })).rejects.toMatchObject({
      code: 'notification.otp_storage_not_configured'
    })
    await expect(service.consume(ref)).rejects.toMatchObject({
      code: 'notification.otp_storage_not_configured'
    })
  })

  // With swallowErrors false an audit failure surfaces as AUDIT_LOG_FAILED.
  it('should propagate AUDIT_LOG_FAILED when not swallowing', async () => {
    const audit = makeAudit()
    audit.create.mockRejectedValue(new Error('db down'))
    const service = new OtpService(makeOptions({}, { swallowErrors: false }), storage, audit)

    await expect(service.generate({ ...ref, deliverVia: 'manual' })).rejects.toMatchObject({
      code: 'notification.audit_log_failed'
    })
  })

  // A non-Error audit rejection rides as-is on the AUDIT_LOG_FAILED `cause`.
  it('should carry a non-Error audit rejection as the cause when not swallowing', async () => {
    const audit = makeAudit()
    audit.create.mockRejectedValue('weird')
    const service = new OtpService(makeOptions({}, { swallowErrors: false }), storage, audit)

    await expect(service.generate({ ...ref, deliverVia: 'manual' })).rejects.toMatchObject({
      code: 'notification.audit_log_failed',
      cause: 'weird'
    })
  })
})

// A consumer-supplied storage that never calls `hashTenantRecipient` is not obliged by
// its contract to refuse a blank scope, so the service has to: otherwise a blank tenant
// reaches the adapter and shares one scope with every other caller that sent a blank one.
describe('OtpService scope validation at the service boundary', () => {
  /** A storage that accepts anything and records that it was reached. */
  function permissiveStorage(): { storage: IOtpStorage; reached: jest.Mock } {
    const reached = jest.fn()
    const storage: IOtpStorage = {
      name: 'permissive-test-storage',
      set: async (...args) => void reached('set', args),
      get: async (...args) => (reached('get', args), null),
      consumeAttempt: async (...args) => (reached('consumeAttempt', args), { status: 'not_found' }),
      update: async (...args) => void reached('update', args),
      delete: async (...args) => void reached('delete', args),
      tryAcquireCooldown: async (...args) => (reached('tryAcquireCooldown', args), true),
      getCooldown: async (...args) => (reached('getCooldown', args), 0),
      clearCooldown: async (...args) => void reached('clearCooldown', args),
      isConfigured: () => true
    }
    return { storage, reached }
  }

  const operations: ReadonlyArray<
    [
      string,
      (service: OtpService, scope: { tenantId: string; recipient: string }) => Promise<unknown>
    ]
  > = [
    ['generate', (s, scope) => s.generate({ ...ref, ...scope, deliverVia: 'manual' })],
    ['resend', (s, scope) => s.resend({ ...ref, ...scope, deliverVia: 'manual' })],
    ['verify', (s, scope) => s.verify({ ...ref, ...scope, code: '123456' })],
    ['consume', (s, scope) => s.consume({ ...ref, ...scope })],
    ['getStatus', (s, scope) => s.getStatus({ ...ref, ...scope })]
  ]
  const blanks: ReadonlyArray<[string, { tenantId: string; recipient: string }, string]> = [
    ['an empty tenant', { tenantId: '', recipient: ref.recipient }, 'tenantId'],
    ['a whitespace-only tenant', { tenantId: '   ', recipient: ref.recipient }, 'tenantId'],
    ['an empty recipient', { tenantId: ref.tenantId, recipient: '' }, 'recipient'],
    ['a whitespace-only recipient', { tenantId: ref.tenantId, recipient: '  ' }, 'recipient']
  ]

  describe.each(operations)('%s', (_name, call) => {
    // The refusal must come before any storage call: a refusal after the adapter was
    // reached would already have read or written under the shared blank scope.
    it.each(blanks)(
      'should refuse %s before reaching the storage',
      async (_label, scope, named) => {
        const { storage, reached } = permissiveStorage()
        const service = new OtpService(makeOptions(), storage, makeAudit())

        await expect(call(service, scope)).rejects.toMatchObject({
          code: 'notification.invalid_scope_identifier',
          response: {
            error: expect.objectContaining({
              details: {
                boundary: 'OtpService',
                parameter: named,
                reason: 'empty or whitespace-only'
              }
            })
          }
        })
        expect(reached).not.toHaveBeenCalled()
      }
    )
  })
})
