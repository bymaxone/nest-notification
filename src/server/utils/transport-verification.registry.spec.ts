/**
 * @fileoverview Holds the verification registry to what lets two copies of the module share it:
 * one registered symbol key, a registry published there when none exists, and a registry already
 * there reused and never written again.
 * @layer server
 */

import type { VerifiableProvider } from './transport-verification'

type Module = typeof import('./transport-verification')

const KEY = Symbol.for('@bymax-one/nest-notification/transport-verification/v1')

const provider = (): VerifiableProvider => ({
  name: 'relay',
  isConfigured: () => true,
  send: async () => ({ messageId: 'm' }),
  verify: async () => undefined
})

/** Loads a fresh copy of the module, as a second bundle entry would carry it. */
function load(): Module {
  let loaded: Module | undefined
  jest.isolateModules(() => {
    loaded = require('./transport-verification') as Module
  })
  if (loaded === undefined) {
    throw new Error('the module did not load')
  }
  return loaded
}

describe('transport verification registry', () => {
  beforeEach(() => {
    Reflect.deleteProperty(globalThis, KEY)
  })

  afterEach(() => {
    Reflect.deleteProperty(globalThis, KEY)
  })

  it('should publish a registry under the registered key when none exists', () => {
    const first = load()
    const one = provider()

    const made = first.verificationOf(one)

    const published: unknown = Reflect.get(globalThis, KEY)
    expect(published).toBeInstanceOf(WeakMap)
    expect((published as WeakMap<object, unknown>).get(one)).toBe(made)
  })

  it('should share one verification between two copies of the module', () => {
    const first = load()
    const second = load()
    const one = provider()

    expect(second.verificationOf(one)).toBe(first.verificationOf(one))
    const replaced = second.replaceVerification(one)
    expect(first.verificationOf(one)).toBe(replaced)
  })

  it('should reuse a registry that is already published, and not write it again', () => {
    const existing = new WeakMap<object, unknown>()
    const writes: unknown[] = []
    Object.defineProperty(globalThis, KEY, {
      configurable: true,
      get: () => existing,
      set: (value: unknown) => {
        writes.push(value)
      }
    })
    const one = provider()

    const made = load().verificationOf(one)

    expect(existing.get(one)).toBe(made)
    expect(writes).toEqual([])
  })

  it('should replace a published value that is not a WeakMap', () => {
    Reflect.set(globalThis, KEY, new Map())
    const one = provider()

    const made = load().verificationOf(one)

    const published: unknown = Reflect.get(globalThis, KEY)
    expect(published).toBeInstanceOf(WeakMap)
    expect((published as WeakMap<object, unknown>).get(one)).toBe(made)
  })
})
