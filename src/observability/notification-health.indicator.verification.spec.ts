/**
 * @fileoverview The readiness answer follows what the relay did, whatever the host's promise carries,
 * and the module loads when a polyfill replaced the global `Promise` before it. That a failed
 * verification's rejection never ends unhandled is asserted in a child process, through
 * `__tests__/unhandled.scenarios.ts`: a test worker's `process` never sees one end unhandled.
 * @layer observability
 */

import { inBothProcesses, scenariosForSuite } from '../server/__tests__/real-process.fixture'

import { NotificationHealthIndicator } from './notification-health.indicator'
import * as scenarios from './__tests__/unhandled.scenarios'

// The scenarios also run in this process. Here the root package resolves through the test
// configuration, and the fake that stands in for it in the child would add a module hook to the
// whole worker, which outlives this file.
jest.mock('./__tests__/root-package.fake', () => ({}))

function provider(verify: () => unknown): never {
  return {
    isConfigured: () => true,
    verify,
    send: () => {
      throw new Error('unused')
    }
  } as never
}

describe('NotificationHealthIndicator against a verification promise with its own then', () => {
  it('should report down, not up, when the failed verification carries a then that resolves', async () => {
    const indicator = new NotificationHealthIndicator(
      provider(() => {
        const failed = Promise.reject(new Error('relay down'))
        // An own constructor that is not %Promise% sends the await through `then`.
        Object.defineProperty(failed, 'constructor', { value: Object })
        Object.defineProperty(failed, 'then', { value: (ok: () => void) => ok() })
        return failed
      })
    )

    const result = await indicator.check()

    expect(result.status).toBe('down')
  })

  it('should report down when the promise carries a then that never listens', async () => {
    const indicator = new NotificationHealthIndicator(
      provider(() => {
        const failed = Promise.reject(new Error('relay down'))
        Object.defineProperty(failed, 'constructor', { value: Object })
        Object.defineProperty(failed, 'then', { value: () => undefined })
        return failed
      }),
      { timeoutMs: 50 }
    )

    const result = await indicator.check()

    expect(result.status).toBe('down')
  })
})

/** Runs one check against a verification that fails, and reports its status. */
async function failedVerification(build: () => Promise<unknown>): Promise<string> {
  const indicator = new NotificationHealthIndicator(provider(build), { timeoutMs: 50 })
  return (await indicator.check()).status
}

describe('NotificationHealthIndicator against a rejected verification the species lookup cannot read', () => {
  const cases: [string, () => Promise<unknown>][] = [
    [
      'an own constructor that is a number',
      () => {
        const failed = Promise.reject(new Error('relay down'))
        Object.defineProperty(failed, 'constructor', { value: 1, configurable: true })
        return failed
      }
    ],
    [
      'an own constructor that is null',
      () => {
        const failed = Promise.reject(new Error('relay down'))
        Object.defineProperty(failed, 'constructor', { value: null, configurable: true })
        return failed
      }
    ],
    [
      'an own constructor getter that throws',
      () => {
        const failed = Promise.reject(new Error('relay down'))
        Object.defineProperty(failed, 'constructor', {
          configurable: true,
          get: () => {
            throw new Error('hostile getter')
          }
        })
        return failed
      }
    ],
    [
      'a subclass whose species getter throws',
      () => {
        class Hostile extends Promise<unknown> {
          static override get [Symbol.species](): PromiseConstructor {
            throw new Error('hostile species')
          }
        }
        return Hostile.reject(new Error('relay down'))
      }
    ]
  ]

  it.each(cases)('should report down with %s', async (_name, build) => {
    expect(await failedVerification(build)).toBe('down')
  })
})

describe('NotificationHealthIndicator when the realm changes while the verification runs', () => {
  afterEach(() => {
    delete (Object.prototype as Record<string, unknown>).then
  })

  it('should report down', async () => {
    const status = await failedVerification(() => {
      Object.defineProperty(Object.prototype, 'then', { configurable: true, value: undefined })
      return Promise.reject(new Error('relay down'))
    })

    expect(status).toBe('down')
  })
})

// A test worker's `process` is a copy the runner made, and a rejection never reaches a listener
// added to it: whether the relay's rejection ends unhandled is observed in a child process.
// Each scenario also runs here first, with the same outcome asserted; it puts back what it
// replaces, and waits out what it leaves to a timer.
describe('NotificationHealthIndicator against a failed verification, in a process that reports unhandled rejections', () => {
  const FAILED_VERIFICATIONS: ReadonlyArray<readonly [string, string, readonly string[]]> = [
    ['a then that never listens', 'thenNeverListens', []],
    ['an own constructor that is a number', 'speciesUnreadable', ['number']],
    ['an own constructor that is null', 'speciesUnreadable', ['null']],
    ['an own constructor getter that throws', 'speciesUnreadable', ['getter']],
    ['a subclass whose species getter throws', 'speciesUnreadable', ['subclass']],
    ['the realm changed while it runs', 'realmChangedDuringVerify', []]
  ]
  const batch = scenariosForSuite(
    'src/observability/__tests__/unhandled.scenarios.ts',
    FAILED_VERIFICATIONS.map(([, name, args]) => ({ name, args }))
  )

  it.each(FAILED_VERIFICATIONS)(
    'should report down and leave nothing unhandled with %s',
    async (_label, name, args) => {
      expect(await inBothProcesses(scenarios, batch, name, args)).toStrictEqual({
        inProcess: 'down',
        child: { outcome: 'down', unhandled: [] }
      })
    }
  )
})

describe('NotificationHealthIndicator against a verification that is not a promise', () => {
  it('should report up when verify returns a plain value', async () => {
    const indicator = new NotificationHealthIndicator(provider(() => undefined))

    const result = await indicator.check()

    expect(result.status).toBe('up')
  })

  it('should report down when verify throws', async () => {
    const indicator = new NotificationHealthIndicator(
      provider(() => {
        throw new Error('relay down')
      })
    )

    const result = await indicator.check()

    expect(result.status).toBe('down')
  })
})

describe('NotificationHealthIndicator when the global Promise was polyfilled before it loads', () => {
  it('should load, since an await reads the prototype of the async function promise', () => {
    const REAL = globalThis.Promise
    function Polyfill(executor: never): Promise<unknown> {
      return new REAL(executor)
    }
    Polyfill.prototype = Object.create(REAL.prototype, { constructor: { value: Polyfill } })
    globalThis.Promise = Polyfill as never
    try {
      expect(() => {
        jest.isolateModules(() => {
          jest.doMock('@bymax-one/nest-notification', () => ({
            BYMAX_NOTIFICATION_EMAIL_PROVIDER: Symbol('provider')
          }))
          require('./notification-health.indicator')
        })
      }).not.toThrow()
    } finally {
      globalThis.Promise = REAL
    }
  })
})

describe('NotificationHealthIndicator against a verification that puts the realm back as it is read', () => {
  afterEach(() => {
    Reflect.deleteProperty(Object.prototype, 'then')
  })

  /* The answer given on the changed realm is `down`, and it does not wait for the time bound. */
  it('should answer down at once, not at the timeout', async () => {
    const indicator = new NotificationHealthIndicator(
      provider(() => {
        const started = Promise.resolve()
        Object.defineProperty(started, 'constructor', {
          get: () => {
            Reflect.deleteProperty(Object.prototype, 'then')
            return undefined
          }
        })
        Object.defineProperty(Object.prototype, 'then', { value: undefined, configurable: true })
        return started
      }),
      { timeoutMs: 2_000 }
    )

    const result = await Promise.race([
      indicator.check(),
      new Promise((resolve) => setTimeout(() => resolve('still waiting'), 500))
    ])

    expect(result).toMatchObject({ status: 'down' })
  })
})
