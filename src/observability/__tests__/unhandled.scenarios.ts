/**
 * @fileoverview Scenarios of the health indicator whose verification ends in a rejection it will not
 * await, run by `scenariosForSuite` of `real-process.fixture` in a child process whose own `process` reports
 * what ends unhandled. Each resolves with the status the check reported; none uses the test runner.
 * @layer test
 */

import './root-package.fake'

import { NotificationHealthIndicator } from '../notification-health.indicator'

const REAL_PROMISE = Promise
const PROTOTYPE = Object.getPrototypeOf((async (): Promise<void> => undefined)()) as object
const CONSTRUCTOR = Object.getOwnPropertyDescriptor(PROTOTYPE, 'constructor') as PropertyDescriptor

/** A configured provider whose verification is `verify`, checked once with a 50 ms bound. */
async function statusOf(
  verify: () => unknown,
  isConfigured: () => boolean = (): boolean => true
): Promise<string> {
  const provider = {
    name: 'p',
    isConfigured,
    verify,
    send: (): never => {
      throw new Error('unused')
    }
  }
  const result = await new NotificationHealthIndicator(provider as never, { timeoutMs: 50 }).check()
  return result.status
}

/** A rejected verification whose own `constructor` is `descriptor`. */
function rejectedWithConstructor(descriptor: PropertyDescriptor): Promise<unknown> {
  const failed = REAL_PROMISE.reject(new Error('relay down'))
  Object.defineProperty(failed, 'constructor', { configurable: true, ...descriptor })
  return failed
}

/** A promise that rejects 30 ms from now: after the check has answered. */
function rejectingLater(): Promise<void> {
  return new REAL_PROMISE<void>((_resolve, reject) => {
    setTimeout(() => {
      reject(new Error('relay down'))
    }, 30)
  })
}

/** The rejected verifications whose species lookup cannot be read: an own `constructor` that is a number,
 * that is null or whose getter throws, and a subclass whose species getter throws. */
const UNREADABLE_SPECIES: ReadonlyMap<string, () => Promise<unknown>> = new Map([
  ['number', (): Promise<unknown> => rejectedWithConstructor({ value: 1 })],
  ['null', (): Promise<unknown> => rejectedWithConstructor({ value: null })],
  [
    'getter',
    (): Promise<unknown> =>
      rejectedWithConstructor({
        get: (): never => {
          throw new Error('hostile getter')
        }
      })
  ],
  [
    'subclass',
    (): Promise<unknown> => {
      class Hostile extends REAL_PROMISE<unknown> {
        static override get [Symbol.species](): PromiseConstructor {
          throw new Error('hostile species')
        }
      }
      return Hostile.reject(new Error('relay down'))
    }
  ]
])

/** A failed verification whose promise carries an own `then` that never calls back. */
export async function thenNeverListens(): Promise<string> {
  return statusOf(() => {
    const failed = REAL_PROMISE.reject(new Error('relay down'))
    Object.defineProperty(failed, 'constructor', { value: Object })
    Object.defineProperty(failed, 'then', { value: () => undefined })
    return failed
  })
}

/** A failed verification whose species lookup cannot be read, `shape` naming how. */
export async function speciesUnreadable(shape: string): Promise<string> {
  const build = UNREADABLE_SPECIES.get(shape)
  if (build === undefined) {
    return `unknown shape ${shape}`
  }
  return statusOf(build)
}

/** A failed verification that plants `Object.prototype.then` while it runs. */
export async function realmChangedDuringVerify(): Promise<string> {
  try {
    return await statusOf(() => {
      Object.defineProperty(Object.prototype, 'then', { configurable: true, value: undefined })
      return REAL_PROMISE.reject(new Error('relay down'))
    })
  } finally {
    Reflect.deleteProperty(Object.prototype, 'then')
  }
}

/** A frozen verification that rejects after the check, returned with `Object.prototype.then` planted. */
export async function frozenRejectsLater(): Promise<string> {
  try {
    return await statusOf(() => {
      const pending = Object.freeze(rejectingLater())
      Object.defineProperty(Object.prototype, 'then', {
        configurable: true,
        value: undefined,
        writable: true
      })
      return pending
    })
  } finally {
    Reflect.deleteProperty(Object.prototype, 'then')
  }
}

/** A frozen verification that rejects after the check, while the first `constructor` read throws. */
export async function frozenWithoutHandler(): Promise<string> {
  return statusOf(
    () => Object.freeze(rejectingLater()),
    () => {
      // Read once by the handler attached to the frozen promise, which throws; the next read is honest.
      Object.defineProperty(PROTOTYPE, 'constructor', {
        configurable: true,
        get() {
          Object.defineProperty(PROTOTYPE, 'constructor', CONSTRUCTOR)
          throw new Error('species lookup')
        }
      })
      return true
    }
  )
}
