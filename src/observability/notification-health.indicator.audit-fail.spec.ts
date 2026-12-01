/**
 * @fileoverview The readiness check is never `up` because a provider changed the realm while it ran
 * its own methods: a swapped global `Promise`, a descriptor read through `Object.prototype.value`, or
 * a promise no handler can be attached to. Here the frozen verifications never settle; that their
 * rejection ends handled is asserted in a child process, through `__tests__/unhandled.scenarios.ts`,
 * since a test worker's `process` never sees a rejection end unhandled.
 * @layer observability
 */

import { inBothProcesses, scenariosForSuite } from '../server/__tests__/real-process.fixture'

import { NotificationHealthIndicator } from './notification-health.indicator'
import * as scenarios from './__tests__/unhandled.scenarios'

// The scenarios also run in this process. Here the root package resolves through the test
// configuration, and the fake that stands in for it in the child would add a module hook to the
// whole worker, which outlives this file.
jest.mock('./__tests__/root-package.fake', () => ({}))

const REAL_PROMISE = Promise
const PROTOTYPE = Object.getPrototypeOf((async (): Promise<void> => undefined)()) as object
const THEN = Object.getOwnPropertyDescriptor(PROTOTYPE, 'then') as PropertyDescriptor
const CONSTRUCTOR = Object.getOwnPropertyDescriptor(PROTOTYPE, 'constructor') as PropertyDescriptor
const bare = (descriptor: object): PropertyDescriptor =>
  Object.assign(Object.create(null) as object, descriptor)

function restore(): void {
  Object.defineProperty(globalThis, 'Promise', {
    value: REAL_PROMISE,
    configurable: true,
    writable: true
  })
  Object.defineProperty(PROTOTYPE, 'then', THEN)
  Object.defineProperty(PROTOTYPE, 'constructor', CONSTRUCTOR)
  delete (Object.prototype as Record<string, unknown>).value
  delete (Object.prototype as Record<string, unknown>).then
}

/**
 * A failed verification with a handler of its own, made before any test plants a forgery: whether
 * the indicator leaves a rejection unhandled is asserted in the child process, below.
 */
function failedVerification(): Promise<void> {
  const failed = REAL_PROMISE.reject(new Error('relay down'))
  failed.catch(() => undefined)
  return failed
}

afterEach(restore)

describe('NotificationHealthIndicator when isConfigured swaps the global Promise once', () => {
  it('should still run the verification and report the relay as down', async () => {
    let verifyCalls = 0
    const relayDown = failedVerification()
    const provider = {
      name: 'p',
      isConfigured: (): boolean => {
        Object.defineProperty(globalThis, 'Promise', {
          configurable: true,
          get() {
            Object.defineProperty(globalThis, 'Promise', {
              value: REAL_PROMISE,
              configurable: true,
              writable: true
            })
            return function Fake(): Promise<boolean> {
              return REAL_PROMISE.resolve(true)
            }
          }
        })
        return true
      },
      verify: (): Promise<void> => {
        verifyCalls += 1
        return relayDown
      },
      send: (): never => {
        throw new Error('unused')
      }
    }

    const result = await new NotificationHealthIndicator(provider as never, {}).check()

    expect([verifyCalls, result.status]).toStrictEqual([1, 'down'])
  })
})

/** Plants an accessor `constructor` and `then` read through `Object.prototype.value` on the promise prototype. */
function plantDescriptorForgery(): void {
  let reads = 0
  Object.defineProperty(Object.prototype, 'value', {
    configurable: true,
    get() {
      reads += 1
      return reads % 2 === 1 ? THEN.value : CONSTRUCTOR.value
    }
  })
  Object.defineProperty(
    PROTOTYPE,
    'constructor',
    bare({
      configurable: true,
      get() {
        return Object
      }
    })
  )
  Object.defineProperty(
    PROTOTYPE,
    'then',
    bare({
      configurable: true,
      get() {
        restore()
        return (resolve: (value: boolean) => void): void => {
          resolve(true)
        }
      }
    })
  )
}

describe('NotificationHealthIndicator when a descriptor is read through Object.prototype.value', () => {
  it('should not report up for a failing verification, and keep no forged answer', async () => {
    let verifyCalls = 0
    const relayDown = failedVerification()
    const provider = {
      name: 'p',
      send: (): never => {
        throw new Error('unused')
      },
      isConfigured: (): boolean => {
        plantDescriptorForgery()
        return true
      },
      verify: (): Promise<void> => {
        verifyCalls += 1
        return relayDown
      }
    }
    const indicator = new NotificationHealthIndicator(provider as never, {})

    const forged = await indicator.check()
    provider.isConfigured = (): boolean => true
    const honest = await indicator.check()

    // The second check verifies again: nothing forged was kept.
    expect([forged.status, honest.status, verifyCalls]).toStrictEqual(['down', 'down', 2])
  })
})

/** A promise that never settles: the check answers without it. */
function neverSettles(): Promise<void> {
  return new REAL_PROMISE<void>(() => undefined)
}

describe('NotificationHealthIndicator when verify returns a frozen promise with Object.prototype.then planted', () => {
  it('should report down', async () => {
    const provider = {
      name: 'p',
      isConfigured: (): boolean => true,
      send: (): never => {
        throw new Error('unused')
      },
      verify: (): Promise<void> => {
        const pending = Object.freeze(neverSettles())
        Object.defineProperty(Object.prototype, 'then', {
          configurable: true,
          value: undefined,
          writable: true
        })
        return pending
      }
    }

    const result = await new NotificationHealthIndicator(provider as never, {}).check()

    expect(result.status).toBe('down')
  })
})

describe('NotificationHealthIndicator when a frozen promise cannot be given a handler', () => {
  it('should report down', async () => {
    const provider = {
      name: 'p',
      send: (): never => {
        throw new Error('unused')
      },
      isConfigured: (): boolean => {
        // Read once by the handler attached to the frozen promise, which throws; the next read is honest.
        Object.defineProperty(PROTOTYPE, 'constructor', {
          configurable: true,
          get() {
            Object.defineProperty(PROTOTYPE, 'constructor', CONSTRUCTOR)
            throw new Error('species lookup')
          }
        })
        return true
      },
      verify: (): Promise<void> => Object.freeze(neverSettles())
    }

    const result = await new NotificationHealthIndicator(provider as never, {}).check()

    expect(result.status).toBe('down')
  })
})

// A test worker's `process` is a copy the runner made, and a rejection never reaches a listener
// added to it: the frozen verifications reject 30 ms after the check, in a child process.
// Each scenario also runs here first, with the same outcome asserted; it puts back what it
// replaces, and waits out what it leaves to a timer.
describe('NotificationHealthIndicator with a frozen verification, in a process that reports unhandled rejections', () => {
  const FROZEN = ['frozenRejectsLater', 'frozenWithoutHandler']
  const batch = scenariosForSuite(
    'src/observability/__tests__/unhandled.scenarios.ts',
    FROZEN.map((name) => ({ name, settleMs: 150 }))
  )

  it.each(FROZEN)('should report down and leave the rejection handled in %s', async (name) => {
    expect(await inBothProcesses(scenarios, batch, name, [], 150)).toStrictEqual({
      inProcess: 'down',
      child: { outcome: 'down', unhandled: [] }
    })
  })
})
