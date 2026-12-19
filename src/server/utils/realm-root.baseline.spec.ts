/**
 * @fileoverview Holds the load baseline of built-ins to what the library's sources call: every static
 * call on a global (`Object.keys`, `Math.max`, `Buffer.from`...) and every call of a method name that
 * a built-in prototype has (an array's `map`, a string's `includes`, a set's `has`...) is a member of
 * the baseline, or is exempt with a reason. The sources are read as syntax, so a comment or a string
 * that mentions a call is not one. A list made by a grep cannot tell receivers apart and misses the
 * next call somebody writes; this one fails on it, and fails on an exemption nothing needs any more.
 * @layer infrastructure
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import * as ts from 'typescript'

import { BASELINE_MEMBERS } from './realm-root'

/** The globals whose static calls are checked. */
const GLOBALS = [
  'Object',
  'Reflect',
  'Array',
  'Math',
  'Number',
  'String',
  'JSON',
  'Symbol',
  'Promise',
  'Date',
  'Buffer',
  'ArrayBuffer',
  'Error',
  'Set',
  'Map',
  'RegExp',
  'BigInt',
  'Boolean',
  'Intl',
  'process'
] as const

/** What is called and left out of the baseline on purpose, and why. */
const EXEMPT: Readonly<Record<string, string>> = {
  'Date.now':
    'The clock. A host that fakes it in a test (jest or sinon fake timers replace Date after the import) must still send; OTP expiry, the cooldown and the health TTL read the live clock and do not guard it: a clock replaced by same-process code is a known limit (SECURITY.md, threat model).',
  'Promise.resolve':
    'Only in the React hook that defers a UI update by a microtask (src/react): no verdict, recipient, scope or code decision depends on it, and the hook never runs on the server.',
  'Promise.all':
    'Only in the executable contract of a consumer storage (src/testing), which runs concurrent calls against that storage in the consumer spec. It ships only as the `./testing` subpath, which no runtime entry imports (src/testing/runtime-entries.spec.ts), and decides no verdict of the library.'
}

const PROTOTYPES: ReadonlyArray<readonly [string, object]> = [
  ['Array', Array.prototype],
  ['String', String.prototype],
  ['Set', Set.prototype],
  ['Map', Map.prototype],
  ['RegExp', RegExp.prototype],
  ['Function', Function.prototype]
]

/** The names of the methods the prototypes above have. */
const METHOD_NAMES: ReadonlySet<string> = new Set(
  PROTOTYPES.flatMap(([, prototype]) =>
    Object.getOwnPropertyNames(prototype).filter(
      (name) =>
        name !== 'constructor' &&
        typeof Object.getOwnPropertyDescriptor(prototype, name)?.value === 'function'
    )
  )
)

/** Method names a call may carry that belong to other classes too, left out of the baseline with a reason. */
const METHOD_EXEMPT: Readonly<Record<string, string>> = {}

interface Calls {
  readonly statics: Map<string, Set<string>>
  readonly methods: Map<string, Set<string>>
}

/**
 * The source files of the library that ship, read as syntax. Read from the folders and not from git,
 * which the sandbox of a mutation run has no history for.
 */
function sources(): string[] {
  return [
    'src/server',
    'src/react',
    'src/shared',
    'src/observability',
    'src/push',
    'src/testing'
  ].flatMap((folder) =>
    readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .map((file) => join(folder, file))
      .filter((file) => file.endsWith('.ts') && !/\.spec\.ts$|__tests__|\.d\.ts$/u.test(file))
  )
}

/** Every static call on a global and every call of a built-in method name, by file. */
function collect(): Calls {
  const calls: Calls = { statics: new Map(), methods: new Map() }
  const note = (map: Map<string, Set<string>>, key: string, file: string): void => {
    map.set(key, (map.get(key) ?? new Set<string>()).add(file))
  }
  for (const file of sources()) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true
    )
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const name = node.expression.name.text
        const receiver = node.expression.expression
        if (ts.isIdentifier(receiver) && (GLOBALS as readonly string[]).includes(receiver.text)) {
          note(calls.statics, `${receiver.text}.${name}`, file)
        } else if (METHOD_NAMES.has(name)) {
          note(calls.methods, name, file)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return calls
}

const calls = collect()

/** Whether the baseline holds `name` of the global `global`. */
const holds = (global: string, name: string): boolean =>
  BASELINE_MEMBERS.some(
    ([holder, key]) => key === name && holder === (globalThis as Record<string, unknown>)[global]
  )

describe('the load baseline of built-ins', () => {
  it('should hold every static call on a global, or have it exempt with a reason', () => {
    const missing = [...calls.statics.keys()].filter((call) => {
      const [global, name] = call.split('.') as [string, string]
      return !holds(global, name) && !(call in EXEMPT)
    })

    expect(missing).toStrictEqual([])
  })

  it('should hold every built-in method name the sources call, or have it exempt with a reason', () => {
    const inBaseline = new Set(BASELINE_MEMBERS.map(([, key]) => String(key)))
    const missing = [...calls.methods.keys()].filter(
      (name) => !inBaseline.has(name) && !(name in METHOD_EXEMPT)
    )

    expect(missing).toStrictEqual([])
  })

  it('should keep no exemption that the sources no longer need', () => {
    const stale = Object.keys(EXEMPT).filter((call) => !calls.statics.has(call))

    expect(stale).toStrictEqual([])
  })

  it('should state a reason for every exemption', () => {
    for (const reason of [...Object.values(EXEMPT), ...Object.values(METHOD_EXEMPT)]) {
      expect(reason.length).toBeGreaterThan(20)
    }
  })

  it('should read the sources: more than a handful of calls, so an empty read cannot pass', () => {
    expect(calls.statics.size).toBeGreaterThan(20)
    expect(calls.methods.size).toBeGreaterThan(30)
  })
})

/**
 * The places that touch a promise through something the realm can replace: a static of `Promise`
 * (`all`, `race`, `resolve`, `try`, `withResolvers`...), by name, bracket or destructuring, and a call
 * of `then`, `catch` or `finally`. A decision never goes through any of them: each await of a verdict
 * is checked by the realm guard right before it. The sources that remain are listed with their count
 * and a reason, and a new one fails here until somebody states why it is not a decision.
 */
const PROMISE_PATTERN =
  /\bPromise\s*(?:\.\s*(?!prototype\b)[A-Za-z_]+|\[)|=\s*Promise\b(?!\s*\.)|\.\s*(?:then|catch|finally)\s*\(|\bthen\s*\.\s*call|\[\s*['"`](?:then|catch|finally)['"`]\s*\]|\bnew\s+Promise\b/gu

/** The reads that stay: the file, how many, and why none of them decides anything. */
const PROMISE_EXEMPT: Readonly<Record<string, { count: number; reason: string }>> = {
  'src/react/useOtpInput.ts': {
    count: 2,
    reason:
      'A hook of the browser bundle, with no library promise, no storage and no verdict to forge.'
  },
  'src/testing/otp-storage-contract.consume.ts': {
    count: 1,
    reason:
      'The executable contract of a consumer storage, run by the consumer in a spec; it reaches no production bundle and decides no verdict of the library.'
  },
  'src/testing/otp-storage-contract.failures.ts': {
    count: 1,
    reason:
      'The executable contract of a consumer storage, run by the consumer in a spec; it reaches no production bundle and decides no verdict of the library.'
  },
  'src/testing/otp-storage-contract.shared.ts': {
    count: 1,
    reason:
      'The executable contract of a consumer storage, run by the consumer in a spec; it reaches no production bundle and decides no verdict of the library.'
  },
  'src/testing/otp-storage-contract.ts': {
    count: 2,
    reason:
      'The executable contract of a consumer storage, run by the consumer in a spec; it reaches no production bundle and decides no verdict of the library.'
  },
  'src/testing/push-device-store-contract.ts': {
    count: 2,
    reason:
      'The executable contract of a consumer store, run by the consumer in a spec; it reaches no production bundle and decides no verdict of the library. One read starts the concurrent writes of the case that registers a token for two users, which needs both in flight.'
  },
  'src/testing/inbox-store-contract.ts': {
    count: 1,
    reason:
      'The executable contract of a consumer store, run by the consumer in a spec; it reaches no production bundle and decides no verdict of the library.'
  },
  'src/testing/preference-store-contract.ts': {
    count: 1,
    reason:
      'The executable contract of a consumer store, run by the consumer in a spec; it reaches no production bundle and decides no verdict of the library.'
  },
  'src/admin/admin-deadline.ts': {
    count: 2,
    reason:
      'The one `new Promise` that rejects on the read own timer and the one `Promise.race` against the read; both promises are made in this file, and a late answer starts no further step, so neither decides a verdict.'
  },
  'src/server/utils/observe.ts': {
    count: 1,
    reason:
      'The one `new Promise` that bounds the wait for a span promise; it settles with no value, so it decides nothing, and the realm is asserted before the answer is returned.'
  }
}

describe('the promises the library reads', () => {
  const found = (): Map<string, number> => {
    const hits = new Map<string, number>()
    for (const folder of ['src']) {
      for (const file of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
        const path = join(folder, file)
        if (!path.endsWith('.ts') || /\.spec\.ts$|__tests__|\.d\.ts$/u.test(path)) {
          continue
        }
        // Printed from the syntax tree, so no comment is left wherever it sits.
        const code = ts
          .createPrinter({ removeComments: true })
          .printFile(ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest))
        const count = [...code.matchAll(PROMISE_PATTERN)].length
        if (count > 0) {
          hits.set(path, count)
        }
      }
    }
    return hits
  }

  it('should read no promise static and call no then, catch or finally outside the listed sources', () => {
    const unexpected = [...found()].filter(([file, count]) => PROMISE_EXEMPT[file]?.count !== count)

    expect(unexpected).toStrictEqual([])
  })

  it('should keep no listed source that no longer reads one', () => {
    const stale = Object.keys(PROMISE_EXEMPT).filter((file) => !found().has(file))

    expect(stale).toStrictEqual([])
  })
})
