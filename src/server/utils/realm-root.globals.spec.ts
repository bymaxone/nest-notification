/**
 * @fileoverview Holds the realm-root check to the globals the library reads by name outside the
 * members of the baseline: the global bindings it constructs or tests against (`Buffer`, `Error`,
 * `TypeError`, `ArrayBuffer`, `Uint8Array`, `WeakMap`, `WeakSet`, `TextDecoder`, `parseInt`), the
 * methods it calls on them, and the `Symbol.hasInstance` an `instanceof` of `Error`, `ArrayBuffer` or
 * `Uint8Array` reads. A replacement made after the import must refuse, and the realm must answer
 * clean again once it is restored.
 * @layer infrastructure
 */

import { assertStandardRealmRoot } from './realm-root'

// Taken before any row replaces anything, so a restore cannot be undone by the row it restores.
const define = Object.defineProperty
const describeOwn = Object.getOwnPropertyDescriptor
const prototypeOf = Object.getPrototypeOf
const setPrototype = Object.setPrototypeOf
const remove = Reflect.deleteProperty

const TYPED_ARRAY = prototypeOf(Uint8Array) as object

/**
 * Runs the check once while `change` holds, undoes it with `undo`, and returns what the check did.
 *
 * @param change - Changes the realm.
 * @param undo - Puts it back.
 * @returns `refused`, or `did not refuse`.
 */
function outcomeWhile(change: () => void, undo: () => void): string {
  change()
  let outcome = 'did not refuse'
  try {
    assertStandardRealmRoot('Owner')
  } catch {
    outcome = 'refused'
  } finally {
    undo()
  }
  return outcome
}

/**
 * Runs the check with `holder[key]` replaced by a function that is not the one there at load.
 *
 * @param holder - The object that holds the member.
 * @param key - The member's name.
 * @returns What the check did.
 */
function outcomeReplaced(holder: object, key: PropertyKey): string {
  const original = describeOwn(holder, key) as PropertyDescriptor
  const replacement = 'get' in original ? { get: () => undefined } : { value: () => undefined }
  return outcomeWhile(
    () => define(holder, key, { ...original, ...replacement }),
    () => define(holder, key, original)
  )
}

describe('a global the library reads by name, replaced after the import', () => {
  const BINDINGS = [
    'Buffer',
    'Error',
    'TypeError',
    'ArrayBuffer',
    'Uint8Array',
    'WeakMap',
    'WeakSet',
    'TextDecoder',
    'parseInt'
  ]

  it.each(BINDINGS)('should refuse when the global %s is replaced', (name) => {
    expect(outcomeReplaced(globalThis, name)).toBe('refused')
  })

  it('should refuse when the global Buffer is assigned, as a host that shims it would', () => {
    const original = describeOwn(globalThis, 'Buffer') as PropertyDescriptor

    const outcome = outcomeWhile(
      () => {
        ;(globalThis as Record<string, unknown>).Buffer = function Shim(): void {}
      },
      () => define(globalThis, 'Buffer', original)
    )

    expect(outcome).toBe('refused')
  })
})

describe('a method the library calls on one of those globals, replaced after the import', () => {
  const MEMBERS: ReadonlyArray<readonly [string, object, string]> = [
    ['ArrayBuffer.isView', ArrayBuffer, 'isView'],
    ['WeakMap.prototype.get', WeakMap.prototype, 'get'],
    ['WeakMap.prototype.has', WeakMap.prototype, 'has'],
    ['WeakMap.prototype.set', WeakMap.prototype, 'set'],
    ['WeakSet.prototype.add', WeakSet.prototype, 'add'],
    ['WeakSet.prototype.delete', WeakSet.prototype, 'delete'],
    ['WeakSet.prototype.has', WeakSet.prototype, 'has'],
    ['TextDecoder.prototype.decode', TextDecoder.prototype, 'decode']
  ]

  it.each(MEMBERS)('should refuse when %s is replaced', (_label, holder, key) => {
    expect(outcomeReplaced(holder, key)).toBe('refused')
  })
})

describe('an instanceof the library makes, answered by a planted Symbol.hasInstance', () => {
  const forge = { value: () => true, configurable: true, writable: true }

  const OWNERS: ReadonlyArray<readonly [string, object]> = [
    ['Error', Error],
    ['ArrayBuffer', ArrayBuffer],
    ['Uint8Array', Uint8Array],
    ['the %TypedArray% Uint8Array inherits from', TYPED_ARRAY]
  ]

  it.each(OWNERS)('should refuse when %s owns one', (_label, owner) => {
    const outcome = outcomeWhile(
      () => define(owner, Symbol.hasInstance, forge),
      () => remove(owner, Symbol.hasInstance)
    )

    expect(outcome).toBe('refused')
  })

  const LINKS: ReadonlyArray<readonly [string, object]> = [
    ['Error', Error],
    ['ArrayBuffer', ArrayBuffer],
    ['Uint8Array', Uint8Array],
    ['%TypedArray%', TYPED_ARRAY]
  ]

  it.each(LINKS)(
    'should refuse when the prototype of %s is one that answers instanceof',
    (_label, link) => {
      const original = prototypeOf(link) as object
      const answering = Object.create(original, { [Symbol.hasInstance]: forge }) as object

      const outcome = outcomeWhile(
        () => setPrototype(link, answering),
        () => setPrototype(link, original)
      )

      expect(outcome).toBe('refused')
    }
  )

  it.each(LINKS)(
    'should refuse when the prototype of %s is replaced by one that owns nothing',
    (_label, link) => {
      const original = prototypeOf(link) as object
      const empty = Object.create(original) as object

      const outcome = outcomeWhile(
        () => setPrototype(link, empty),
        () => setPrototype(link, original)
      )

      expect(outcome).toBe('refused')
    }
  )

  it('should count one planted Symbol.hasInstance as one', () => {
    define(Error, Symbol.hasInstance, forge)
    let response: unknown
    try {
      assertStandardRealmRoot('Owner')
    } catch (error) {
      response = (error as { getResponse?: () => unknown }).getResponse?.()
    } finally {
      remove(Error, Symbol.hasInstance)
    }

    expect(JSON.stringify(response)).toContain('holds 1 key(s)')
  })

  it('should load and count nothing when a chain ends at null before the import', () => {
    const original = prototypeOf(Error) as object
    let forged: number | string = 'not loaded'
    setPrototype(Error, null)
    try {
      jest.isolateModules(() => {
        const loaded = require('./realm-instance-of') as typeof import('./realm-instance-of')
        forged = loaded.forgedInstanceChecks()
      })
    } catch (error) {
      forged = String(error)
    } finally {
      setPrototype(Error, original)
    }

    expect(forged).toBe(0)
  })
})

describe('the realm once every global is restored', () => {
  it('should not refuse', () => {
    expect(() => assertStandardRealmRoot('Owner')).not.toThrow()
  })
})
