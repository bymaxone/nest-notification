/**
 * @fileoverview A wrong code is never accepted when a replaceable built-in, hooked to plant a forged
 * promise on its first call, runs anywhere on the verify path; and a promise the library started and
 * will not await never ends unhandled, whatever `Promise.prototype.constructor` answers. Each row
 * also states whether the hook fired: a built-in the realm check knows is refused before verify calls
 * it, and the timers are never called by verify at all. A test worker's `process` never sees a
 * rejection end unhandled, so that part is asserted in a child process, through the scenarios in
 * `__tests__/unhandled.scenarios.ts`.
 * @layer application
 */

import { scenariosForSuite } from '../__tests__/real-process.fixture'
import { silence } from '../utils/realm-root'
import { InMemoryOtpStorage } from '../providers/in-memory-otp.storage'
import { OtpService } from './otp.service'
import { makeAudit, makeOptions, ref } from './__tests__/otp-service.fixtures'

const PROTO = Promise.prototype
const REAL_CONSTRUCTOR = Object.getOwnPropertyDescriptor(PROTO, 'constructor') as PropertyDescriptor
const REAL_THEN = Object.getOwnPropertyDescriptor(PROTO, 'then') as PropertyDescriptor
const WRONG = '000000x'
const FORGED = {
  status: 'ok',
  entry: { code: WRONG, attempts: 1, maxAttempts: 5, expiresAt: Date.now() + 1_000_000 }
}

type Slot = { holder: Record<string, unknown>; name: string; label: string }

/** The built-ins verify could call, with whether the hook fires and how verify then ends. */
const SLOTS: ReadonlyArray<Slot & { fired: boolean; outcome: string }> = [
  {
    holder: Map.prototype as never,
    name: 'set',
    label: 'Map.prototype.set',
    fired: false,
    outcome: 'threw'
  },
  {
    holder: Array.prototype as never,
    name: 'push',
    label: 'Array.prototype.push',
    fired: false,
    outcome: 'threw'
  },
  {
    holder: Array.prototype as never,
    name: 'indexOf',
    label: 'Array.prototype.indexOf',
    fired: false,
    outcome: 'threw'
  },
  {
    holder: Array.prototype as never,
    name: 'includes',
    label: 'Array.prototype.includes',
    fired: false,
    outcome: 'threw'
  },
  {
    holder: Object as never,
    name: 'freeze',
    label: 'Object.freeze',
    fired: false,
    outcome: 'threw'
  },
  { holder: Date as never, name: 'now', label: 'Date.now', fired: true, outcome: 'threw' },
  {
    holder: Map.prototype as never,
    name: 'get',
    label: 'Map.prototype.get',
    fired: false,
    outcome: 'threw'
  }
]

/** The scheduling built-ins: verify, with no observer and no email, never calls them. */
const TIMERS: readonly Slot[] = [
  { holder: globalThis as never, name: 'setTimeout', label: 'setTimeout' },
  { holder: globalThis as never, name: 'clearTimeout', label: 'clearTimeout' },
  { holder: globalThis as never, name: 'queueMicrotask', label: 'queueMicrotask' },
  { holder: performance as never, name: 'now', label: 'performance.now' }
]

function restorePromises(): void {
  Object.defineProperty(PROTO, 'constructor', REAL_CONSTRUCTOR)
  Object.defineProperty(PROTO, 'then', REAL_THEN)
}

/** The swap a hooked built-in performs: another constructor, a then that forges once, both restored. */
function plantForgery(): void {
  Object.defineProperty(PROTO, 'constructor', {
    value: function Fake() {
      /* never constructed */
    },
    writable: true,
    configurable: true
  })
  Object.defineProperty(PROTO, 'then', {
    value: function then(onFulfilled: (value: unknown) => unknown) {
      restorePromises()
      onFulfilled(FORGED)
    },
    writable: true,
    configurable: true
  })
}

/**
 * Verifies a wrong code while `slot` plants the forgery on its first call.
 *
 * @param slot - The built-in to hook.
 * @returns How verify ended (`FORGED`, `refused` or `threw`) and whether the hook fired.
 */
async function verifyHooked(slot: Slot): Promise<{ outcome: string; fired: boolean }> {
  const service = new OtpService(makeOptions(), new InMemoryOtpStorage(), makeAudit())
  await service.generate({ ...ref, deliverVia: 'manual' })
  const original = slot.holder[slot.name] as (...a: unknown[]) => unknown
  let fired = false
  slot.holder[slot.name] = function (this: unknown, ...args: unknown[]) {
    if (!fired) {
      fired = true
      plantForgery()
    }
    return original.apply(this, args)
  }
  try {
    const result = await service.verify({ ...ref, code: WRONG })
    return { outcome: result.valid ? 'FORGED' : 'refused', fired }
  } catch {
    return { outcome: 'threw', fired }
  } finally {
    slot.holder[slot.name] = original
    restorePromises()
  }
}

describe('OtpService.verify with a built-in that plants a forgery on its first call', () => {
  afterEach(restorePromises)

  it.each(SLOTS.map((slot) => [slot.label, slot] as const))(
    'should not accept a wrong code when %s plants the forgery',
    async (_label, slot) => {
      const { outcome, fired } = await verifyHooked(slot)

      expect({ outcome, fired }).toStrictEqual({ outcome: slot.outcome, fired: slot.fired })
    }
  )

  // No timer runs on the verify path, so none can plant a forgery there.
  it.each(TIMERS.map((slot) => [slot.label, slot] as const))(
    'should refuse a wrong code without calling %s',
    async (_label, slot) => {
      expect(await verifyHooked(slot)).toStrictEqual({ outcome: 'refused', fired: false })
    }
  )
})

describe('a promise the library started and will not await', () => {
  afterEach(restorePromises)

  // `then` reads `constructor` of the promise it is called on, so a getter that throws would keep the
  // handler from being attached; the promise carries its own `constructor` instead. That nothing ends
  // unhandled is asserted in a child process, below; here, that `silence` returns.
  it('should not throw when Promise.prototype.constructor throws', () => {
    const rejecting = Promise.reject(new Error('library-own-rejection'))
    Object.defineProperty(PROTO, 'constructor', {
      configurable: true,
      get() {
        throw new Error('hostile')
      }
    })

    const silenced = silence(rejecting)
    restorePromises()

    expect(silenced).toBeUndefined()
  })

  it('should refuse a refused store call when the constructor throws', async () => {
    const storage = new InMemoryOtpStorage()
    const service = new OtpService(makeOptions(), storage, makeAudit())
    await service.generate({ ...ref, deliverVia: 'manual' })
    storage.consumeAttempt = (() => {
      Object.defineProperty(PROTO, 'constructor', {
        configurable: true,
        get() {
          throw new Error('hostile')
        }
      })
      return Promise.reject(new Error('store-rejection'))
    }) as never

    // Restored before anything else awaits: the runner's own promises read the same `constructor`.
    const outcome = await service.verify({ ...ref, code: WRONG }).then(
      () => 'resolved',
      (error: { code?: string }) => error.code
    )
    restorePromises()

    expect(outcome).toBe('notification.invalid_scope_identifier')
  })
})

// A test worker's `process` is a copy the runner made, and a rejection never reaches a listener
// added to it: whether one ends unhandled is observed in a child process.
describe('the cases above, in a process that reports unhandled rejections', () => {
  const batch = scenariosForSuite('src/server/services/__tests__/unhandled.scenarios.ts', [
    ...SLOTS.map((slot) => ({ name: 'verifyWithHookedBuiltin', args: [slot.label] })),
    { name: 'silenceConstructorThrows' },
    { name: 'verifyConstructorThrows' }
  ])

  it.each(SLOTS.map((slot) => [slot.label, slot] as const))(
    'should leave no rejection unhandled when %s is hooked',
    (label, slot) => {
      expect(batch.outcome('verifyWithHookedBuiltin', [label])).toStrictEqual({
        outcome: `${slot.outcome}, ${slot.fired ? 'after the hook fired' : 'the hook never fired'}`,
        unhandled: []
      })
    }
  )

  it('should leave no rejection unhandled when it silences a promise while the constructor throws', () => {
    expect(batch.outcome('silenceConstructorThrows')).toStrictEqual({
      outcome: 'silenced',
      unhandled: []
    })
  })

  it('should leave no rejection unhandled on a refused store call when the constructor throws', () => {
    expect(batch.outcome('verifyConstructorThrows')).toStrictEqual({
      outcome: 'rejected notification.invalid_scope_identifier',
      unhandled: []
    })
  })
})
