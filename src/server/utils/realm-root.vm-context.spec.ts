/**
 * @fileoverview Holds the realm-root check to what it does inside a `vm` context whose sandbox object
 * provides globals, as a test runner's does: it runs in a child process, because the failure it guards
 * against is not an exception. Reading the descriptor of such a global while the context's root owns
 * a `get` or a `set` accessor makes V8 abort the whole process ("NamedPropertyDescriptorCallback
 * Invalid property descriptor"); the check must refuse that root, never read those descriptors, and
 * never run the planted accessor. Every case runs in one child, each in a context of its own, and each
 * test asserts its own case; a case that aborts the child leaves the later ones without a report, so
 * they fail too. Each case also runs the check once in the test worker, whose realm is clean, so a
 * mutation run that picks tests by the code they cover picks these.
 * @layer infrastructure
 */

import { bundle, runNode } from '../__tests__/real-process.fixture'
import { assertStandardRealmRoot } from './realm-root'

/** A setup that plants an accessor named `name` on the context's root, counting the times it runs. */
const plant = (name: string): string =>
  `Object.defineProperty(root, '${name}', { get() { ran += 1; throw new Error('ran') }, configurable: true })`

const REPLACE_DECODER = `vm.runInContext('globalThis.TextDecoder = function Shim() {}', context)`
const SHIM_DECODER = `sandbox.TextDecoder = class Shim extends TextDecoder {}`

/** Each case by name: the setup run with the context's root as `root`, and what changes `sandbox` first. */
const CASES: Readonly<Record<string, readonly [setup: string, before: string]>> = {
  clean: ['', ''],
  'accessor get': [plant('get'), ''],
  'accessor set': [plant('set'), ''],
  'replaced, and get': [`${REPLACE_DECODER}\n${plant('get')}`, ''],
  replaced: [REPLACE_DECODER, ''],
  shimmed: ['', SHIM_DECODER],
  'shimmed, then replaced': [
    `vm.runInContext('globalThis.TextDecoder = TextDecoder.prototype.constructor.bind(null)', context)`,
    SHIM_DECODER
  ]
}

/** Marks a line that carries a case's report. */
const REPORT = 'case-report:'

/**
 * A block that loads the bundle inside a fresh `vm` context whose sandbox provides `Buffer`,
 * `ArrayBuffer`, `Uint8Array`, `TextDecoder` and `process`, as a test runner's does (after `before` has
 * changed `sandbox`), runs `setup` with the context's root as `root`, calls the check, and prints what it
 * did and how many times a planted accessor ran.
 */
const inContext = (file: string, name: string, setup: string, before: string): string => `
;(() => {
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
console.log(${JSON.stringify(REPORT)} + JSON.stringify([${JSON.stringify(name)}, JSON.stringify({ outcome, ran })]))
})()
`

let printed = new Map<string, string>()
let status: number | null = null

beforeAll(() => {
  const lib = bundle('src/server/utils/realm-root.ts')
  try {
    const script = Object.entries(CASES)
      .map(([name, [setup, before]]) => inContext(lib.file, name, setup, before))
      .join('')
    const result = runNode(
      lib,
      `const vm = require('node:vm')\nconst fs = require('node:fs')\n${script}`
    )
    status = result.status
    printed = new Map(
      result.stdout
        .split('\n')
        .filter((line) => line.startsWith(REPORT))
        .map((line) => JSON.parse(line.slice(REPORT.length)) as [string, string])
    )
  } finally {
    lib.remove()
  }
}, 30_000)

/**
 * Runs the check in the test worker, and reads what the case printed in the child.
 *
 * @returns What the worker's check did, what the case printed, and the child's exit status.
 */
function run(name: keyof typeof CASES): { worker: string; printed: string; status: number | null } {
  let worker = 'accepted'
  try {
    assertStandardRealmRoot('Owner')
  } catch {
    worker = 'refused'
  }
  return { worker, printed: printed.get(name) ?? '', status }
}

describe('the realm-root check inside a vm context that provides globals', () => {
  it('should accept the clean context', () => {
    expect(run('clean')).toStrictEqual({
      worker: 'accepted',
      printed: JSON.stringify({ outcome: 'accepted', ran: 0 }),
      status: 0
    })
  })

  it.each(['get', 'set'])(
    'should refuse a root that owns a %s accessor, without running it or ending the process',
    (name) => {
      expect(run(`accessor ${name}`)).toStrictEqual({
        worker: 'accepted',
        printed: JSON.stringify({ outcome: 'notification.invalid_scope_identifier', ran: 0 }),
        status: 0
      })
    }
  )

  it('should still refuse when a global of the sandbox is replaced and the root owns get', () => {
    expect(run('replaced, and get')).toStrictEqual({
      worker: 'accepted',
      printed: JSON.stringify({ outcome: 'notification.invalid_scope_identifier', ran: 0 }),
      status: 0
    })
  })

  it('should refuse a global of the sandbox replaced after the import', () => {
    expect(run('replaced')).toStrictEqual({
      worker: 'accepted',
      printed: JSON.stringify({ outcome: 'notification.invalid_scope_identifier', ran: 0 }),
      status: 0
    })
  })

  it('should accept a sandbox global shimmed before the import, and refuse it replaced after', () => {
    expect([run('shimmed'), run('shimmed, then replaced')]).toStrictEqual([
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
