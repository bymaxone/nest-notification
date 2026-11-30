/**
 * @fileoverview Holds the realm-root check to what it does inside a `vm` context whose sandbox object
 * provides globals, as a test runner's does: it runs in a child process, because the failure it guards
 * against is not an exception. Reading the descriptor of such a global while the context's root owns
 * a `get` or a `set` accessor makes V8 abort the whole process ("NamedPropertyDescriptorCallback
 * Invalid property descriptor"); the check must refuse that root, never read those descriptors, and
 * never run the planted accessor. Each case also runs the check once in the test worker, whose realm is
 * clean, so a mutation run that picks tests by the code they cover picks these.
 * @layer infrastructure
 */

import { bundle, runNode } from '../__tests__/real-process.fixture'
import type { Bundle } from '../__tests__/real-process.fixture'
import { assertStandardRealmRoot } from './realm-root'

let lib: Bundle

beforeAll(() => {
  lib = bundle('src/server/utils/realm-root.ts')
})

afterAll(() => lib.remove())

/**
 * A script that loads the bundle inside a `vm` context whose sandbox provides `Buffer`,
 * `ArrayBuffer`, `Uint8Array`, `TextDecoder` and `process`, as a test runner's does (after `before` has changed `sandbox`), runs `setup`
 * with the context's root as `root`, calls the check, and prints what it did and how many times a
 * planted accessor ran.
 */
const inContext = (file: string, setup: string, before: string): string => `
const vm = require('node:vm')
const fs = require('node:fs')
const sandbox = { Buffer, ArrayBuffer, Uint8Array, TextDecoder, process }
${before}
const context = vm.createContext(sandbox)
const wrapped = vm.runInContext('(function (module, exports, require) {' + fs.readFileSync(${JSON.stringify(file)}, 'utf8') + '\\n})', context)
const loaded = { exports: {} }
wrapped(loaded, loaded.exports, require)
const root = vm.runInContext('Object.prototype', context)
let ran = 0
${setup}
let outcome = 'accepted'
try { loaded.exports.assertStandardRealmRoot('Owner') } catch (error) { outcome = String(error.code) }
console.log(JSON.stringify({ outcome, ran }))
`

/**
 * Runs the check in the test worker, then `setup` and the check in the context.
 *
 * @returns What the worker's check did, what the script printed, and the exit status.
 */
function run(
  setup: string,
  before = ''
): { worker: string; printed: string; status: number | null } {
  let worker = 'accepted'
  try {
    assertStandardRealmRoot('Owner')
  } catch {
    worker = 'refused'
  }
  const result = runNode(lib, inContext(lib.file, setup, before))
  return { worker, printed: result.stdout.trim(), status: result.status }
}

describe('the realm-root check inside a vm context that provides globals', () => {
  it('should accept the clean context', () => {
    expect(run('')).toStrictEqual({
      worker: 'accepted',
      printed: JSON.stringify({ outcome: 'accepted', ran: 0 }),
      status: 0
    })
  })

  it.each(['get', 'set'])(
    'should refuse a root that owns a %s accessor, without running it or ending the process',
    (name) => {
      const setup = `Object.defineProperty(root, '${name}', { get() { ran += 1; throw new Error('ran') }, configurable: true })`

      expect(run(setup)).toStrictEqual({
        worker: 'accepted',
        printed: JSON.stringify({ outcome: 'notification.invalid_scope_identifier', ran: 0 }),
        status: 0
      })
    }
  )

  it('should still refuse when a global of the sandbox is replaced and the root owns get', () => {
    const setup = [
      `vm.runInContext('globalThis.TextDecoder = function Shim() {}', context)`,
      `Object.defineProperty(root, 'get', { get() { ran += 1; throw new Error('ran') }, configurable: true })`
    ].join('\n')

    expect(run(setup)).toStrictEqual({
      worker: 'accepted',
      printed: JSON.stringify({ outcome: 'notification.invalid_scope_identifier', ran: 0 }),
      status: 0
    })
  })

  it('should refuse a global of the sandbox replaced after the import', () => {
    const setup = `vm.runInContext('globalThis.TextDecoder = function Shim() {}', context)`

    expect(run(setup)).toStrictEqual({
      worker: 'accepted',
      printed: JSON.stringify({ outcome: 'notification.invalid_scope_identifier', ran: 0 }),
      status: 0
    })
  })

  it('should accept a sandbox global shimmed before the import, and refuse it replaced after', () => {
    const shim = `sandbox.TextDecoder = class Shim extends TextDecoder {}`

    expect([
      run('', shim),
      run(
        `vm.runInContext('globalThis.TextDecoder = TextDecoder.prototype.constructor.bind(null)', context)`,
        shim
      )
    ]).toStrictEqual([
      { worker: 'accepted', printed: JSON.stringify({ outcome: 'accepted', ran: 0 }), status: 0 },
      {
        worker: 'accepted',
        printed: JSON.stringify({ outcome: 'notification.invalid_scope_identifier', ran: 0 }),
        status: 0
      }
    ])
  })

  it.each(['get', 'set'])(
    'should refuse a root that owns a %s accessor in the test worker, without running it',
    (name) => {
      const provided = ['Buffer', 'ArrayBuffer', 'Uint8Array', 'TextDecoder'].map(
        (key) =>
          [key, Object.getOwnPropertyDescriptor(globalThis, key) as PropertyDescriptor] as const
      )
      const ran = jest.fn()
      let outcome = 'accepted'
      for (const [key] of provided) {
        Reflect.deleteProperty(globalThis, key)
      }
      Object.defineProperty(Object.prototype, name, { get: ran, configurable: true })
      try {
        assertStandardRealmRoot('Owner')
      } catch (error) {
        outcome = String((error as { code?: unknown }).code)
      } finally {
        Reflect.deleteProperty(Object.prototype, name)
        for (const [key, descriptor] of provided) {
          Object.defineProperty(globalThis, key, descriptor)
        }
      }

      expect({ outcome, ran: ran.mock.calls.length }).toStrictEqual({
        outcome: 'notification.invalid_scope_identifier',
        ran: 0
      })
    }
  )
})
