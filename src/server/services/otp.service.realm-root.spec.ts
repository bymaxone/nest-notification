/**
 * @fileoverview Holds `OtpService` to the realm check the adapters make: while `Object.prototype` holds
 * a key that is not standard, or a built-in the check compares was replaced, `generate` and `verify`
 * are refused with the typed refusal, at the entry and again after each store call whose answer is
 * about to decide something. The store given to the service says what reached it.
 * @layer domain
 */

import type { IOtpStorage } from '../interfaces/otp-storage.interface'
import { HASH_PROTOTYPE, HMAC_PROTOTYPE } from '../utils/captured-crypto'
import { InMemoryOtpStorage } from '../providers/in-memory-otp.storage'

import {
  emailSendTemplate,
  emailServiceStub,
  makeAudit,
  makeOptions,
  ref
} from './__tests__/otp-service.fixtures'
import { NotificationService } from './notification.service'
import { OtpService } from './otp.service'

const REFUSAL = { code: 'notification.invalid_scope_identifier' }

/** Awaits `attempt`, which must be refused by the realm check on behalf of `OtpService`, and not by another. */
async function expectRefusal(attempt: Promise<unknown>): Promise<void> {
  const caught = await attempt.then(
    () => undefined,
    (error: unknown) => error
  )

  expect(caught).toMatchObject(REFUSAL)
  expect((caught as { getResponse(): unknown }).getResponse()).toMatchObject({
    error: { details: { boundary: 'OtpService' } }
  })
}
const SECRET = 'a-secret-of-at-least-thirty-two-bytes!'

function plant(): void {
  Object.defineProperty(Object.prototype, 'planted', {
    value: 1,
    configurable: true,
    writable: true,
    enumerable: true
  })
}

/** A store that plants a key on the realm root once the named method has answered, and counts its calls. */
function planting(after: string | undefined, nth = 1): { storage: IOtpStorage; called: string[] } {
  const inner = new InMemoryOtpStorage()
  const called: string[] = []
  let planted = false
  let seen = 0
  const storage = new Proxy(inner, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown
      if (typeof value !== 'function') {
        return value
      }
      return async (...args: unknown[]) => {
        called.push(String(property))
        const answer = await (value as (...a: unknown[]) => unknown).apply(target, args)
        if (property === after) {
          seen += 1
        }
        if (property === after && seen === nth && !planted) {
          planted = true
          plant()
        }
        return answer
      }
    }
  }) as IOtpStorage
  return { storage, called }
}

function service(storage: IOtpStorage, otp: Record<string, unknown> = {}): OtpService {
  return new OtpService(
    makeOptions({ codeSecret: SECRET, ...otp }),
    storage,
    makeAudit(),
    emailServiceStub
  )
}

/** Runs `body` with `holder[name]` replaced, and puts the original property back at once. */
function replacing<T>(holder: object, name: string, value: unknown, body: () => T): T {
  const original = Object.getOwnPropertyDescriptor(holder, name) as PropertyDescriptor
  Object.defineProperty(holder, name, { value, configurable: true, writable: true })
  try {
    return body()
  } finally {
    Object.defineProperty(holder, name, original)
  }
}

beforeEach(() => {
  emailSendTemplate.mockReset()
  emailSendTemplate.mockResolvedValue({ messageId: 'm1' })
})

afterEach(() => {
  Reflect.deleteProperty(Object.prototype, 'planted')
})

describe('OtpService while the realm root is polluted', () => {
  it('should refuse generate at its entry, before any store call or delivery', async () => {
    const { storage, called } = planting(undefined)
    plant()

    await expectRefusal(service(storage).generate({ ...ref }))

    expect(called).toStrictEqual([])
    expect(emailSendTemplate).not.toHaveBeenCalled()
  })

  it('should refuse verify at its entry, before any store call', async () => {
    const { storage, called } = planting(undefined)
    plant()

    await expectRefusal(service(storage).verify({ ...ref, code: '123456' }))

    expect(called).toStrictEqual([])
  })

  it('should refuse generate when a key is planted while the cooldown is being taken, before a code is stored or sent', async () => {
    const { storage, called } = planting('tryAcquireCooldown')

    await expectRefusal(service(storage).generate({ ...ref }))

    expect(called).not.toContain('set')
    expect(emailSendTemplate).not.toHaveBeenCalled()
  })

  it('should refuse verify, and never accept the code, when a key is planted while the attempt is counted', async () => {
    const { storage } = planting('consumeAttempt')
    const issuing = service(storage)
    await issuing.generate({ ...ref })
    const sent = emailSendTemplate.mock.calls.at(-1)?.[0] as { data: { code: string } }

    await expectRefusal(issuing.verify({ ...ref, code: sent.data.code }))
  })

  it('should refuse verify, and never accept the code, when a key is planted while the failure is counted', async () => {
    const { storage, called } = planting('recordFailure')
    const issuing = service(storage)
    await issuing.generate({ ...ref })
    const sent = emailSendTemplate.mock.calls.at(-1)?.[0] as { data: { code: string } }

    await expectRefusal(issuing.verify({ ...ref, code: sent.data.code }))

    expect(called).not.toContain('consumeAttempt')
  })
})

describe('OtpService when the realm check refuses after a store call', () => {
  it('should release the cooldown it took, so the recipient can generate again once the root is clean', async () => {
    const { storage } = planting('tryAcquireCooldown')
    const issuing = service(storage)
    await expectRefusal(issuing.generate({ ...ref }))
    Reflect.deleteProperty(Object.prototype, 'planted')

    const again = await issuing.generate({ ...ref })

    expect(again.expiresAt).toBeGreaterThan(Date.now())
  })

  it('should keep the code that was already live when the refusal comes after the cooldown lapsed', async () => {
    const { storage } = planting('tryAcquireCooldown', 2)
    const issuing = service(storage)
    await issuing.generate({ ...ref })
    const sent = emailSendTemplate.mock.calls.at(-1)?.[0] as { data: { code: string } }
    // The cooldown has run out; the code has not.
    await storage.clearCooldown(ref.tenantId, 'jane@acme.com', ref.purpose)
    await expectRefusal(issuing.generate({ ...ref }))
    Reflect.deleteProperty(Object.prototype, 'planted')

    const verdict = await issuing.verify({ ...ref, code: sent.data.code })

    expect(verdict).toStrictEqual({ valid: true })
  })

  it('should refuse verify, and never accept the code, when a key is planted while the code is consumed', async () => {
    const { storage } = planting('deleteIfCode')
    const consuming = service(storage, { consumeOnVerify: true })
    await consuming.generate({ ...ref })
    const sent = emailSendTemplate.mock.calls.at(-1)?.[0] as { data: { code: string } }

    await expectRefusal(consuming.verify({ ...ref, code: sent.data.code }))
  })
})

describe('OtpService with a built-in replaced, which the verdict would have read', () => {
  it('should refuse a purpose nothing registered when Set.prototype.has answers true', async () => {
    const { storage } = planting(undefined)
    const strict = service(storage, { strictPurposes: true, perPurpose: { login: { length: 8 } } })

    const attempt = replacing(
      Set.prototype,
      'has',
      () => true,
      () => strict.generate({ ...ref, purpose: 'unknown_flow', deliverVia: 'manual' })
    )

    await expectRefusal(attempt)
  })

  it.each([
    ['Hmac', HMAC_PROTOTYPE, 'digest'],
    ['Hmac', HMAC_PROTOTYPE, 'update'],
    ['Hash', HASH_PROTOTYPE, 'digest'],
    ['Hash', HASH_PROTOTYPE, 'update']
  ] as const)(
    'should refuse generate, so no digest is stored, when %s.prototype.%s was replaced',
    async (_label, holder, name) => {
      const { storage, called } = planting(undefined)
      const issuing = service(storage)

      const attempt = replacing(
        holder,
        name,
        function (this: unknown) {
          return name === 'update' ? this : 'constant'
        },
        () => issuing.generate({ ...ref })
      )

      await expectRefusal(attempt)
      expect(called).not.toContain('set')
    }
  )

  it('should keep a locked code locked when Map.prototype.has answers false', async () => {
    const issuing = new InMemoryOtpStorage()
    const locked = service(issuing, { defaultMaxAttempts: 1, codeSecret: SECRET })
    await locked.generate({ ...ref })
    const sent = emailSendTemplate.mock.calls.at(-1)?.[0] as { data: { code: string } }
    await locked.verify({ ...ref, code: sent.data.code === '999999' ? '999998' : '999999' })

    const attempt = replacing(
      Map.prototype,
      'has',
      () => false,
      () => locked.verify({ ...ref, code: sent.data.code })
    )

    await expectRefusal(attempt)
  })
})

describe('OtpService when the realm changes under its last store or audit call', () => {
  /*
   * The audit writer looks at the realm when the write settles. A change queued two microtasks after
   * the write lands between that look and the method's resumption, and the code, which nobody was
   * sent by email, is still not reported as issued.
   */
  it('should refuse a manual generate when the realm changes between the audit write and the answer', async () => {
    const audit = makeAudit()
    audit.create.mockImplementation(() => {
      queueMicrotask(() => queueMicrotask(plant))
      return Promise.resolve()
    })
    const otp = new OtpService(makeOptions({}), new InMemoryOtpStorage(), audit)

    await expectRefusal(otp.generate({ ...ref, deliverVia: 'manual' }))
  })

  /* The guess that was counted consumes nothing once the realm has changed. */
  it('should not consume the code after counting the attempt changed the realm', async () => {
    const { storage, called } = planting('consumeAttempt')
    const otp = service(storage, { consumeOnVerify: true })
    await otp.generate({ ...ref })
    const sent = emailSendTemplate.mock.calls.at(-1)?.[0] as { data: { code: string } }

    await expectRefusal(otp.verify({ ...ref, code: sent.data.code }))

    expect(called).toContain('consumeAttempt')
    expect(called).not.toContain('deleteIfCode')
  })

  /* The failure count is left as it is once the consumption has changed the realm. */
  it('should not clear the failures after consuming the code changed the realm', async () => {
    const { storage, called } = planting('deleteIfCode')
    const otp = service(storage, { consumeOnVerify: true })
    await otp.generate({ ...ref })
    const sent = emailSendTemplate.mock.calls.at(-1)?.[0] as { data: { code: string } }

    await expectRefusal(otp.verify({ ...ref, code: sent.data.code }))

    expect(called).toContain('deleteIfCode')
    expect(called).not.toContain('clearFailures')
  })

  /* No status is built from answers read before the realm changed. */
  it('should refuse a status whose cooldown read changed the realm', async () => {
    const { storage } = planting('getCooldown')

    await expectRefusal(service(storage).getStatus({ ...ref }))
  })

  /* The facade has the last word on a dispatch whose channel had no check left to make. */
  it('should refuse, as NotificationService, a dispatched consume whose last store call changed the realm', async () => {
    const storage = new InMemoryOtpStorage()
    jest.spyOn(storage, 'clearFailures').mockImplementation(async () => {
      await Promise.resolve()
      plant()
    })
    const facade = new NotificationService(undefined, service(storage))

    const attempt = facade.dispatch({
      channel: 'otp',
      tenantId: ref.tenantId,
      payload: { action: 'consume', recipient: ref.recipient, purpose: ref.purpose }
    })

    await expect(attempt).rejects.toMatchObject({
      ...REFUSAL,
      response: { error: { details: { boundary: 'NotificationService' } } }
    })
  })
})
