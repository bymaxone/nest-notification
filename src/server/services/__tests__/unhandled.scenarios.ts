/**
 * @fileoverview Scenarios of `OtpService` in which a host call or a replaced built-in leaves the
 * library holding a promise it does not await, run by `scenariosForSuite` of `real-process.fixture` in a
 * child process whose own `process` reports what ends unhandled. Each resolves with how the call
 * ended; none uses the test runner, so the options are built here rather than by the spec fixtures.
 * @layer test
 */

import { types } from 'node:util'

import { Logger } from '@nestjs/common'
import type { LoggerService } from '@nestjs/common'

import { loggedAll } from '../../__tests__/logged'
import { resolveOptions } from '../../config/resolved-options'
import type { ResolvedNotificationOptions } from '../../config/resolved-options'
import type { INotificationLogRepository } from '../../interfaces/notification-log-repository.interface'
import { InMemoryOtpStorage } from '../../providers/in-memory-otp.storage'
import { own, silence } from '../../utils/realm-root'
import { EmailService } from '../email.service'
import { OtpService } from '../otp.service'

const REF = { tenantId: 'tenant_a', recipient: 'jane@acme.com', purpose: 'email_verification' }
const WRONG = '000000x'
const PROTO = Promise.prototype
const REAL_CONSTRUCTOR = Object.getOwnPropertyDescriptor(PROTO, 'constructor') as PropertyDescriptor
const REAL_THEN = Object.getOwnPropertyDescriptor(PROTO, 'then') as PropertyDescriptor
const REAL_SPECIES = Object.getOwnPropertyDescriptor(Promise, Symbol.species) as PropertyDescriptor
const REAL_IS_PROMISE = types.isPromise

/** Every warning the library writes in this process, as `loggedAll` reads it. */
const warnings: string[] = []
const QUIET: LoggerService = {
  log: (): void => undefined,
  error: (): void => undefined,
  warn: (message: unknown, ...rest: unknown[]): void => {
    warnings.push(loggedAll([message, ...rest]))
  }
}
Logger.overrideLogger(QUIET)

/** Puts back every built-in a scenario replaces. */
function restore(): void {
  Object.defineProperty(PROTO, 'constructor', REAL_CONSTRUCTOR)
  Object.defineProperty(PROTO, 'then', REAL_THEN)
  Object.defineProperty(Promise, Symbol.species, REAL_SPECIES)
  Object.defineProperty(types, 'isPromise', { value: REAL_IS_PROMISE, writable: true })
  Reflect.deleteProperty(Array.prototype, 'then')
}

/** Resolves after `ms`. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** An audit sink whose `create` is the scenario's to replace. */
function plainAudit(): INotificationLogRepository {
  return { name: 'audit', create: async (): Promise<void> => undefined }
}

/** The options of an OTP channel on the in-memory store. */
function otpOptions(): ResolvedNotificationOptions {
  return resolveOptions({
    otp: { storage: InMemoryOtpStorage },
    audit: { repository: plainAudit() }
  })
}

/** Replaces a method of `target` with `value`, for the scenario's lifetime. */
function replace(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, writable: true, configurable: true })
}

/** Leaves `Promise[Symbol.species]` throwing, the way a host call can. */
function throwingSpecies(): void {
  Object.defineProperty(Promise, Symbol.species, {
    configurable: true,
    get() {
      throw new Error('hostile species')
    }
  })
}

/** Leaves `Promise.prototype.constructor` throwing, the way a host call can. */
function throwingConstructor(): void {
  Object.defineProperty(PROTO, 'constructor', {
    configurable: true,
    get() {
      throw new Error('hostile')
    }
  })
}

/** Plants a constructor that is not %Promise% and a `then` that restores the realm and answers `answer`. */
function plantSelfRestoringThen(answer: unknown): void {
  Object.defineProperty(PROTO, 'constructor', {
    value: function Fake() {
      /* never constructed */
    },
    writable: true,
    configurable: true
  })
  Object.defineProperty(PROTO, 'then', {
    value: function then(onFulfilled: (value: unknown) => unknown) {
      restore()
      onFulfilled(answer)
    },
    writable: true,
    configurable: true
  })
}

/** A service that has issued a code for `REF` on `storage`. */
async function liveService(
  storage = new InMemoryOtpStorage(),
  audit = plainAudit(),
  observer?: object
): Promise<OtpService> {
  const service = new OtpService(otpOptions(), storage, audit, undefined, observer as never)
  await service.generate({ ...REF, deliverVia: 'manual' })
  return service
}

/** Runs `call` and names how it ended: `resolved`, or the code of what it rejected with. */
async function codeOf(call: () => Promise<unknown>): Promise<string> {
  try {
    const value: unknown = await call()
    return Reflect.get(Object(value), 'valid') === true ? 'resolved VALID' : 'resolved'
  } catch (error) {
    return `rejected ${String((error as { code?: unknown }).code ?? 'without a code')}`
  } finally {
    restore()
  }
}

/** A verify with a wrong code; the call is refused, then the realm is put back. */
function wrongVerify(service: OtpService): Promise<string> {
  return codeOf(() => service.verify({ ...REF, code: WRONG }))
}

/** verify, when `Promise[Symbol.species]` throws on a refused store call. */
export async function verifySpeciesThrows(): Promise<string> {
  const storage = new InMemoryOtpStorage()
  const service = await liveService(storage)
  replace(storage, 'consumeAttempt', () => {
    throwingSpecies()
    replace(Array.prototype, 'then', undefined)
    return Promise.reject(new Error('store-rejection'))
  })
  return wrongVerify(service)
}

/** verify, when `isPromise` is replaced and a `then` planted while a refused store call rejects. */
export async function verifyIsPromiseReplaced(): Promise<string> {
  const storage = new InMemoryOtpStorage()
  const service = await liveService(storage)
  replace(storage, 'consumeAttempt', () => {
    replace(types, 'isPromise', () => false)
    replace(PROTO, 'then', function then() {
      /* planted */
    })
    return Promise.reject(new Error('store-rejection'))
  })
  return wrongVerify(service)
}

/** generate, when a throwing species rides a refused cooldown call. */
export async function generateSpeciesThrows(): Promise<string> {
  const storage = new InMemoryOtpStorage()
  const service = new OtpService(otpOptions(), storage, plainAudit())
  replace(storage, 'tryAcquireCooldown', () => {
    throwingSpecies()
    return Promise.reject(new Error('store-rejection'))
  })
  // The caller attaches to this scenario's promise when it is returned: plant after that.
  await pause(0)
  return codeOf(() => service.generate({ ...REF, deliverVia: 'manual' }))
}

/** `silence` on a pinned promise that rejects, while species throws. */
export async function silencePinnedSpeciesThrows(): Promise<string> {
  const pinned = own(Promise.reject(new Error('late')))
  throwingSpecies()
  silence(pinned)
  restore()
  return 'silenced'
}

/** generate, when the audit call of a refused branch plants a forgery: `cooldown` or `delivery`. */
export async function generateAuditForgery(branch: string): Promise<string> {
  const audit = plainAudit()
  const service = new OtpService(otpOptions(), new InMemoryOtpStorage(), audit)
  if (branch === 'cooldown') {
    await service.generate({ ...REF, deliverVia: 'manual' })
  } else {
    replace(service, 'deliverOtp', () => Promise.reject(new Error('delivery down')))
  }
  replace(audit, 'create', () => {
    plantSelfRestoringThen(undefined)
    return Promise.resolve()
  })
  return codeOf(() =>
    service.generate({ ...REF, deliverVia: branch === 'cooldown' ? 'manual' : 'email' })
  )
}

/** generate, when the store call that undoes a failed delivery plants a forgery. */
export async function generateCleanupForgery(): Promise<string> {
  const storage = new InMemoryOtpStorage()
  const service = new OtpService(otpOptions(), storage, plainAudit())
  replace(service, 'deliverOtp', () => Promise.reject(new Error('delivery down')))
  replace(storage, 'clearCooldown', () => {
    plantSelfRestoringThen(undefined)
    return Promise.resolve(false)
  })
  return codeOf(() => service.generate({ ...REF, deliverVia: 'email' }))
}

/** verify, against a span that starts the operation and settles 20 ms later, on a store that resets. */
export async function verifySpanSettlesLate(): Promise<string> {
  const storage = new InMemoryOtpStorage()
  const observer = {
    span: (_name: string, _attributes: object, fn: () => Promise<unknown>): Promise<void> => {
      void fn()
      return pause(20)
    }
  }
  const service = await liveService(storage, plainAudit(), observer)
  replace(storage, 'consumeAttempt', async () => {
    throw Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' })
  })
  const outcome = await wrongVerify(service)
  await pause(40)
  return outcome
}

/** verify, against a span that returns its own rejected promise carrying its own `then` or `constructor`. */
export async function verifySpanOwnRejected(shape: string): Promise<string> {
  const observer = {
    span: (_name: string, _attributes: object, fn: () => Promise<unknown>): Promise<never> => {
      void fn()
      const rejected = Promise.reject(new Error('span failed'))
      if (shape === 'constructor') {
        Object.defineProperty(rejected, 'constructor', { value: Object })
      }
      Object.defineProperty(rejected, 'then', {
        value: (ok: (value: unknown) => void): void => ok(undefined)
      })
      return rejected
    }
  }
  const service = await liveService(new InMemoryOtpStorage(), plainAudit(), observer)
  const outcome = await codeOf(() => service.verify({ ...REF, code: WRONG }))
  await pause(20)
  return outcome
}

/** The built-ins the verify path calls, by the label the spec gives them. */
const HOOKABLE: ReadonlyMap<string, readonly [object, string]> = new Map([
  ['Map.prototype.set', [Map.prototype, 'set']],
  ['Array.prototype.push', [Array.prototype, 'push']],
  ['Array.prototype.indexOf', [Array.prototype, 'indexOf']],
  ['Array.prototype.includes', [Array.prototype, 'includes']],
  ['Object.freeze', [Object, 'freeze']],
  ['Date.now', [Date, 'now']],
  ['Map.prototype.get', [Map.prototype, 'get']]
])

/** A verdict a forged record would give: the store's `ok`, with the wrong code as the stored one. */
const FORGED = {
  status: 'ok',
  entry: { code: WRONG, attempts: 1, maxAttempts: 5, expiresAt: Date.now() + 1_000_000 }
}

/** verify with a wrong code, while the built-in named `label` plants a forgery on its first call. */
export async function verifyWithHookedBuiltin(label: string): Promise<string> {
  const [holder, name] = HOOKABLE.get(label) ?? [globalThis, label]
  const service = await liveService()
  const original = Reflect.get(holder, name) as (...args: unknown[]) => unknown
  let fired = false
  replace(holder, name, function (this: unknown, ...args: unknown[]): unknown {
    if (!fired) {
      fired = true
      plantSelfRestoringThen(FORGED)
    }
    return Reflect.apply(original, this, args)
  })
  let outcome: string
  try {
    outcome = (await service.verify({ ...REF, code: WRONG })).valid ? 'FORGED' : 'refused'
  } catch {
    outcome = 'threw'
  } finally {
    replace(holder, name, original)
    restore()
  }
  await pause(5)
  return `${outcome}, ${fired ? 'after the hook fired' : 'the hook never fired'}`
}

/** `silence` on a rejected promise while `Promise.prototype.constructor` throws. */
export async function silenceConstructorThrows(): Promise<string> {
  const rejecting = Promise.reject(new Error('library-own-rejection'))
  throwingConstructor()
  silence(rejecting)
  restore()
  return 'silenced'
}

/** verify, when the refused store call leaves `Promise.prototype.constructor` throwing. */
export async function verifyConstructorThrows(): Promise<string> {
  const storage = new InMemoryOtpStorage()
  const service = await liveService(storage)
  replace(storage, 'consumeAttempt', () => {
    throwingConstructor()
    return Promise.reject(new Error('store-rejection'))
  })
  return wrongVerify(service)
}

/** The startup check of the default template, when `hasTemplate` rejects with a revoked proxy. */
export async function templateCheckRevokedProxy(): Promise<string> {
  const options = resolveOptions({
    otp: { storage: InMemoryOtpStorage },
    email: {
      provider: { name: 'p', isConfigured: () => true, send: async () => ({ messageId: 'm' }) },
      defaultFrom: 'no-reply@acme.com'
    },
    audit: { repository: plainAudit() }
  })
  const renderer = {
    name: 'r',
    hasTemplate: async (): Promise<boolean> => {
      const { proxy, revoke } = Proxy.revocable({}, {})
      revoke()
      return Promise.reject(proxy)
    },
    render: async (): Promise<never> => Promise.reject(new Error('not rendered'))
  }
  const provider = {
    name: 'p',
    isConfigured: (): boolean => true,
    send: async (): Promise<{ messageId: string }> => ({ messageId: 'm' })
  }
  const emailService = new EmailService(options, provider, renderer, plainAudit())
  const service = new OtpService(options, new InMemoryOtpStorage(), plainAudit(), emailService)
  service.onModuleInit()
  await pause(20)
  const ours = warnings.filter((line) => line.includes('OTP_TEMPLATE_NOT_RESOLVED'))
  return ours
    .map((line) => (line.includes('unprintable error') ? 'unprintable error' : line))
    .join(', ')
}
