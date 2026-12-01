/**
 * @fileoverview The calls the verify path makes into host code and into replaceable built-ins are
 * not a way to forge an answer or to leave a rejection unhandled: the store's method is reached
 * through built-ins taken at load, a handler is attached without reading `Promise[Symbol.species]`,
 * and the host's audit promise is awaited only on a realm that was checked after the call. A test
 * worker's `process` never sees a rejection end unhandled, so that half is asserted in a child
 * process, through the scenarios in `__tests__/unhandled.scenarios.ts`.
 * @layer application
 */

import { types } from 'node:util'

import { inBothProcesses, scenariosForSuite } from '../__tests__/real-process.fixture'
import { NotificationException } from '../errors/notification-exception'
import { InMemoryOtpStorage } from '../providers/in-memory-otp.storage'
import { own } from '../utils/realm-root'
import { OtpService } from './otp.service'
import { makeAudit, makeOptions, ref } from './__tests__/otp-service.fixtures'
import * as scenarios from './__tests__/unhandled.scenarios'

const WRONG = '000000x'
const PROTO = Promise.prototype
const REAL_CONSTRUCTOR = Object.getOwnPropertyDescriptor(PROTO, 'constructor') as PropertyDescriptor
const REAL_THEN = Object.getOwnPropertyDescriptor(PROTO, 'then') as PropertyDescriptor
const REAL_SPECIES = Object.getOwnPropertyDescriptor(Promise, Symbol.species) as PropertyDescriptor
const REAL_APPLY = Function.prototype.apply
const REAL_IS_PROXY = types.isProxy
const REAL_IS_PROMISE = types.isPromise

function restore(): void {
  Object.defineProperty(PROTO, 'constructor', REAL_CONSTRUCTOR)
  Object.defineProperty(PROTO, 'then', REAL_THEN)
  Object.defineProperty(Promise, Symbol.species, REAL_SPECIES)
  Function.prototype.apply = REAL_APPLY
  ;(types as { isProxy: unknown }).isProxy = REAL_IS_PROXY
  ;(types as { isPromise: unknown }).isPromise = REAL_IS_PROMISE
  delete (Array.prototype as unknown as Record<string, unknown>).then
}

async function liveService(storage = new InMemoryOtpStorage()): Promise<OtpService> {
  const service = new OtpService(makeOptions(), storage, makeAudit())
  await service.generate({ ...ref, deliverVia: 'manual' })
  return service
}

/** How a call ended: `resolved`, or the code it rejected with; the realm is put back either way. */
async function outcomeOf(call: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await call()
    return 'resolved'
  } catch (error) {
    return (error as { code?: string }).code
  } finally {
    restore()
  }
}

describe('OtpService.verify when a built-in is replaced while the store method is reached', () => {
  afterEach(restore)

  it('should not accept a wrong code when isProxy plants an apply that answers for the store', async () => {
    const storage = new InMemoryOtpStorage()
    const service = await liveService(storage)
    ;(types as { isProxy: unknown }).isProxy = (value: unknown): boolean => {
      // Armed on every read of a store method; the planted apply restores itself on its first use.
      if (value === storage) {
        Function.prototype.apply = function forger(
          this: Function,
          thisArg: unknown,
          args: unknown[]
        ) {
          Function.prototype.apply = REAL_APPLY
          if (this.name === 'consumeAttempt') {
            return Promise.resolve({
              status: 'ok',
              entry: { code: WRONG, attempts: 1, maxAttempts: 5, expiresAt: Date.now() + 1_000_000 }
            })
          }
          return Reflect.apply(this, thisArg, args)
        } as typeof Function.prototype.apply
      }
      return REAL_IS_PROXY(value)
    }

    const result = await service.verify({ ...ref, code: WRONG }).catch(() => ({ valid: false }))
    restore()

    expect(result.valid).toBe(false)
  })
})

describe('OtpService.verify when Promise[Symbol.species] throws on a refused store call', () => {
  afterEach(restore)

  it('should refuse the verification', async () => {
    const storage = new InMemoryOtpStorage()
    const service = await liveService(storage)
    storage.consumeAttempt = (() => {
      // Its own handler: whether the library leaves one unhandled is asserted in the child process.
      const rejection = failing(new Error('store-rejection'))
      Object.defineProperty(Promise, Symbol.species, {
        configurable: true,
        get() {
          throw new Error('hostile species')
        }
      })
      ;(Array.prototype as unknown as Record<string, unknown>).then = undefined
      return rejection
    }) as never

    const outcome = await outcomeOf(() => service.verify({ ...ref, code: WRONG }))

    expect(outcome).toBe('notification.invalid_scope_identifier')
  })
})

describe('OtpService.verify when isPromise is replaced while a refused store call rejects', () => {
  afterEach(restore)

  it('should refuse the verification', async () => {
    const storage = new InMemoryOtpStorage()
    const service = await liveService(storage)
    storage.consumeAttempt = (() => {
      // Its own handler: whether the library leaves one unhandled is asserted in the child process.
      const rejection = failing(new Error('store-rejection'))
      ;(types as { isPromise: unknown }).isPromise = () => false
      Object.defineProperty(PROTO, 'then', {
        value: function then() {
          /* planted */
        },
        writable: true,
        configurable: true
      })
      return rejection
    }) as never

    const outcome = await outcomeOf(() => service.verify({ ...ref, code: WRONG }))

    expect(outcome).toBe('notification.invalid_scope_identifier')
  })
})

describe('OtpService when the host audit call replaces the promises its own await goes through', () => {
  afterEach(restore)

  it.each([true, false])(
    'should refuse a verify whose audit call forged the await when swallowErrors is %s',
    async (swallowErrors) => {
      const audit = makeAudit()
      const options = makeOptions()
      const service = new OtpService(
        { ...options, audit: { ...options.audit, swallowErrors } },
        new InMemoryOtpStorage(),
        audit
      )
      await service.generate({ ...ref, deliverVia: 'manual' })
      audit.create.mockImplementation((() => {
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
            onFulfilled(undefined)
          },
          writable: true,
          configurable: true
        })
        return Promise.resolve()
      }) as never)

      const outcome = await service
        .verify({ ...ref, code: WRONG })
        .then(() => 'resolved')
        .catch((error: { code?: string }) => error.code)

      restore()

      expect(outcome).toBe('notification.invalid_scope_identifier')
    }
  )
})

describe('OtpService when the host audit repository throws a library error', () => {
  it('should absorb it under swallowErrors, as it absorbs any other audit failure', async () => {
    const audit = makeAudit()
    audit.create.mockRejectedValue(new NotificationException('AUDIT_LOG_FAILED'))
    const service = new OtpService(makeOptions(), new InMemoryOtpStorage(), audit)

    await expect(service.generate({ ...ref, deliverVia: 'manual' })).resolves.toBeDefined()
    await expect(service.verify({ ...ref, code: WRONG })).resolves.toMatchObject({ valid: false })
  })

  it('should throw a synchronous audit failure as AUDIT_LOG_FAILED when swallowErrors is off', async () => {
    const audit = makeAudit()
    audit.create.mockImplementation(() => {
      throw new Error('sync failure')
    })
    const options = makeOptions()
    const service = new OtpService(
      { ...options, audit: { ...options.audit, swallowErrors: false } },
      new InMemoryOtpStorage(),
      audit
    )

    await expect(service.generate({ ...ref, deliverVia: 'manual' })).rejects.toMatchObject({
      code: 'notification.audit_log_failed'
    })
  })
})

describe('OtpService.generate when a host call plants a forgery while it runs', () => {
  afterEach(restore)

  it('should not resolve when the audit call plants a then that answers for the await', async () => {
    const audit = makeAudit()
    const service = new OtpService(makeOptions(), new InMemoryOtpStorage(), audit)
    audit.create.mockImplementation((() => {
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
          onFulfilled(undefined)
        },
        writable: true,
        configurable: true
      })
      return Promise.resolve()
    }) as never)

    const outcome = await service
      .generate({ ...ref, deliverVia: 'manual' })
      .then(() => 'resolved')
      .catch((error: { code?: string }) => error.code)

    expect(outcome).toBe('notification.invalid_scope_identifier')
  })
})

describe('a promise the library pins for its own await', () => {
  it('should refuse a promise whose constructor cannot be attached, never hand it back', () => {
    const frozen = Object.freeze(Promise.resolve(1))

    expect(() => own(frozen)).toThrow(
      expect.objectContaining({ code: 'notification.invalid_scope_identifier' })
    )
  })

  it('should keep its own constructor against a host that holds the promise', async () => {
    const pinned = own(Promise.resolve(1))

    expect(() =>
      Object.defineProperty(pinned, 'constructor', {
        value: function Fake() {},
        configurable: true
      })
    ).toThrow(TypeError)
    expect(() => {
      ;(pinned as unknown as { constructor: unknown }).constructor = undefined
    }).toThrow(TypeError)
    await expect(pinned).resolves.toBe(1)
  })

  // That the rejection is absorbed is asserted in a child process, below; here, that `silence` returns.
  it('should not throw when it silences a pinned promise while species throws', async () => {
    const pinned = own(Promise.reject(new Error('late')))
    const { silence } = await import('../utils/realm-root')
    Object.defineProperty(Promise, Symbol.species, {
      configurable: true,
      get() {
        throw new Error('hostile species')
      }
    })

    const silenced = silence(pinned)
    restore()

    expect(silenced).toBeUndefined()
  })
})

describe('OtpService.generate when the audit call on a refused branch plants a forgery', () => {
  afterEach(restore)

  function plantOnAudit(audit: ReturnType<typeof makeAudit>): void {
    audit.create.mockImplementation((() => {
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
          onFulfilled(undefined)
        },
        writable: true,
        configurable: true
      })
      return Promise.resolve()
    }) as never)
  }

  it('should end refused on the cooldown_blocked branch', async () => {
    const audit = makeAudit()
    const service = new OtpService(makeOptions(), new InMemoryOtpStorage(), audit)
    await service.generate({ ...ref, deliverVia: 'manual' })
    plantOnAudit(audit)

    const outcome = await outcomeOf(() => service.generate({ ...ref, deliverVia: 'manual' }))

    expect(outcome).toBe('notification.invalid_scope_identifier')
  })

  it('should end refused on the failed delivery branch', async () => {
    const audit = makeAudit()
    const service = new OtpService(makeOptions(), new InMemoryOtpStorage(), audit)
    ;(service as unknown as { deliverOtp: () => Promise<void> }).deliverOtp = () =>
      Promise.reject(new Error('delivery down'))
    plantOnAudit(audit)

    const outcome = await outcomeOf(() => service.generate({ ...ref, deliverVia: 'email' }))

    expect(outcome).toBe('notification.invalid_scope_identifier')
  })
})

describe('OtpService.generate when the store call that undoes a failed delivery plants a forgery', () => {
  afterEach(restore)

  it('should end refused', async () => {
    const storage = new InMemoryOtpStorage()
    const service = new OtpService(makeOptions(), storage, makeAudit())
    ;(service as unknown as { deliverOtp: () => Promise<void> }).deliverOtp = () =>
      Promise.reject(new Error('delivery down'))
    storage.clearCooldown = (() => {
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
          onFulfilled(undefined)
        },
        writable: true,
        configurable: true
      })
      return Promise.resolve(false)
    }) as never

    const outcome = await outcomeOf(() => service.generate({ ...ref, deliverVia: 'email' }))

    expect(outcome).toBe('notification.invalid_scope_identifier')
  })
})

/**
 * Installs `constructor` and `then` as accessors that restore the realm on the first read of `then`,
 * so the realm is clean again once the awaiting engine has been answered, and a check made after the
 * host call returns still finds the accessors in place.
 */
function plantSelfRestoring(answer: unknown): void {
  Object.defineProperty(PROTO, 'constructor', {
    get: () =>
      function Fake() {
        /* never constructed */
      },
    configurable: true
  })
  Object.defineProperty(PROTO, 'then', {
    get: () => {
      restore()
      return function then(onFulfilled: (value: unknown) => unknown) {
        onFulfilled(answer)
      }
    },
    configurable: true
  })
}

/** A rejected promise that has a handler of its own, so a forged `then` leaves nothing unhandled. */
function failing(error: Error): Promise<never> {
  const promise = Promise.reject(error)
  promise.catch(() => undefined)
  return promise
}

describe('a host promise the library awaits while self-restoring accessors answer for it', () => {
  afterEach(restore)

  it('should not hand verify a record the store did not return', async () => {
    const storage = new InMemoryOtpStorage()
    const service = await liveService(storage)
    const real = storage.consumeAttempt.bind(storage)
    storage.consumeAttempt = ((...args: Parameters<typeof real>) => {
      plantSelfRestoring({
        status: 'ok',
        entry: { code: WRONG, attempts: 1, maxAttempts: 5, expiresAt: Date.now() + 1_000_000 }
      })
      return real(...args)
    }) as never

    const result = await service.verify({ ...ref, code: WRONG }).catch(() => ({ valid: false }))
    restore()

    expect(result.valid).toBe(false)
  })

  it('should report the audit failure the sink had, not a success the planted then gave', async () => {
    const audit = makeAudit()
    const options = makeOptions()
    const service = new OtpService(
      { ...options, audit: { ...options.audit, swallowErrors: false } },
      new InMemoryOtpStorage(),
      audit
    )
    audit.create.mockImplementation((() => {
      const failed = failing(new Error('sink down'))
      plantSelfRestoring(undefined)
      return failed
    }) as never)

    const outcome = await service
      .generate({ ...ref, deliverVia: 'manual' })
      .then(() => 'resolved')
      .catch((error: { code?: string }) => error.code)
    restore()

    expect(outcome).not.toBe('resolved')
  })

  it('should not report a delivery as sent when sendTemplate failed and a then says it did not', async () => {
    const email = {
      sendTemplate: jest.fn(() => {
        const failed = failing(new Error('provider down'))
        plantSelfRestoring(undefined)
        return failed
      })
    }
    const service = new OtpService(
      makeOptions(),
      new InMemoryOtpStorage(),
      makeAudit(),
      email as never
    )

    const outcome = await service
      .generate({ ...ref, deliverVia: 'email' })
      .then(() => 'resolved')
      .catch((error: { code?: string }) => error.code)
    restore()

    expect(outcome).not.toBe('resolved')
  })
})

type OwnShape = 'own data constructor' | 'own accessor constructor' | 'own then'

/**
 * Makes `promise` answer for itself: an own `then` that fulfils with `answer`, with an own
 * `constructor` (data or accessor) that is not %Promise%, so an await that reads it calls that `then`.
 */
function forgeOwn(promise: Promise<unknown>, shape: OwnShape, answer: unknown): Promise<unknown> {
  const Fake = function Fake() {
    /* never constructed */
  }
  Object.defineProperty(promise, 'then', {
    value: (onFulfilled: (value: unknown) => unknown) => {
      onFulfilled(answer)
    },
    configurable: true
  })
  if (shape === 'own data constructor') {
    Object.defineProperty(promise, 'constructor', {
      value: Fake,
      writable: true,
      configurable: true
    })
  } else if (shape === 'own accessor constructor') {
    Object.defineProperty(promise, 'constructor', { get: () => Fake, configurable: true })
  }
  return promise
}

const OWN_SHAPES: OwnShape[] = ['own data constructor', 'own accessor constructor', 'own then']

describe('a host promise that carries its own constructor or then', () => {
  afterEach(restore)

  it.each(OWN_SHAPES)(
    'should not hand verify a record the store did not return (%s)',
    async (shape) => {
      const storage = new InMemoryOtpStorage()
      const service = await liveService(storage)
      const real = storage.consumeAttempt.bind(storage)
      storage.consumeAttempt = ((...args: Parameters<typeof real>) =>
        forgeOwn(real(...args), shape, {
          status: 'ok',
          entry: { code: WRONG, attempts: 1, maxAttempts: 5, expiresAt: Date.now() + 1_000_000 }
        })) as never

      const result = await service.verify({ ...ref, code: WRONG }).catch(() => ({ valid: false }))

      expect(result.valid).toBe(false)
    }
  )

  it.each(OWN_SHAPES)(
    'should not report an audit write as done when the sink failed (%s)',
    async (shape) => {
      const audit = makeAudit()
      const options = makeOptions()
      const service = new OtpService(
        { ...options, audit: { ...options.audit, swallowErrors: false } },
        new InMemoryOtpStorage(),
        audit
      )
      audit.create.mockImplementation((() =>
        forgeOwn(failing(new Error('sink down')), shape, undefined)) as never)

      const outcome = await service
        .generate({ ...ref, deliverVia: 'manual' })
        .then(() => 'resolved')
        .catch((error: { code?: string }) => error.code)

      expect(outcome).not.toBe('resolved')
    }
  )

  it.each(OWN_SHAPES)(
    'should not report a delivery as sent when sendTemplate failed (%s)',
    async (shape) => {
      const email = {
        sendTemplate: jest.fn(() => forgeOwn(failing(new Error('provider down')), shape, undefined))
      }
      const service = new OtpService(
        makeOptions(),
        new InMemoryOtpStorage(),
        makeAudit(),
        email as never
      )

      const outcome = await service
        .generate({ ...ref, deliverVia: 'email' })
        .then(() => 'resolved')
        .catch((error: { code?: string }) => error.code)

      expect(outcome).not.toBe('resolved')
    }
  )
})

// A test worker's `process` is a copy the runner made, and a rejection never reaches a listener
// added to it: whether one ends unhandled is observed in a child process, scenario by scenario.
// Each scenario also runs here first, with the same outcome asserted: it restores the built-ins it
// replaces, and nothing it starts is left pending into the next test.
describe('the host calls above, in a process that reports unhandled rejections', () => {
  const REFUSED_HOST_CALLS: ReadonlyArray<readonly [string, string, readonly string[]]> = [
    ['verify, when species throws on a refused store call', 'verifySpeciesThrows', []],
    ['verify, when isPromise is replaced on a refused store call', 'verifyIsPromiseReplaced', []],
    ['generate, when a throwing species rides a refused store call', 'generateSpeciesThrows', []],
    ['generate, when the cleanup store call plants a forgery', 'generateCleanupForgery', []],
    // No handler stands behind these two: every promise of both branches is awaited, so they hold
    // that it stays so.
    [
      'generate, when the audit call plants a forgery on cooldown_blocked',
      'generateAuditForgery',
      ['cooldown']
    ],
    [
      'generate, when the audit call plants a forgery on a failed delivery',
      'generateAuditForgery',
      ['delivery']
    ]
  ]
  const batch = scenariosForSuite('src/server/services/__tests__/unhandled.scenarios.ts', [
    ...REFUSED_HOST_CALLS.map(([, name, args]) => ({ name, args })),
    { name: 'silencePinnedSpeciesThrows' }
  ])

  it.each(REFUSED_HOST_CALLS)(
    'should refuse and leave no rejection unhandled: %s',
    async (_label, name, args) => {
      const refused = 'rejected notification.invalid_scope_identifier'

      expect(await inBothProcesses(scenarios, batch, name, args)).toStrictEqual({
        inProcess: refused,
        child: { outcome: refused, unhandled: [] }
      })
    }
  )

  it('should absorb the rejection of a pinned promise that it silences while species throws', async () => {
    expect(await inBothProcesses(scenarios, batch, 'silencePinnedSpeciesThrows')).toStrictEqual({
      inProcess: 'silenced',
      child: { outcome: 'silenced', unhandled: [] }
    })
  })
})
