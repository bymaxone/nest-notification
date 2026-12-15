/**
 * @fileoverview Runs library code in a real child process, for the specs that need a realm they
 * cannot make in a test worker: one started with `--disable-proto=delete`, one whose root prototype
 * is frozen, one where a thrown error would end the process. The source is bundled by esbuild into
 * a file under the system temporary directory, with `node_modules` left external.
 * @layer test
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(__dirname, '../../..')

/**
 * The folder of the build tool that brings esbuild. esbuild is not a dependency of this package, and
 * under a strict install only that tool's own folder can resolve it. The path is the real one: node
 * does not follow the link `node_modules/tsup` when it resolves from there.
 */
export const BUILD_TOOL_PACKAGE = realpathSync(join(ROOT, 'node_modules/tsup/package.json'))

const esbuild = createRequire(BUILD_TOOL_PACKAGE)('esbuild') as {
  buildSync(options: Record<string, unknown>): unknown
  stop(): Promise<void>
}

/** What a child process did. */
export interface ChildResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

/** A bundled entry and the directory that holds it. */
export interface Bundle {
  readonly file: string
  remove(): void
}

/**
 * Bundles a source file of the library into one CommonJS file.
 *
 * @param entry - A path relative to the repository root.
 * @returns The bundle, with a function that deletes it.
 */
export function bundle(entry: string): Bundle {
  const directory = mkdtempSync(join(tmpdir(), 'real-process-'))
  const file = join(directory, 'entry.cjs')
  // buildSync starts a worker thread that hosts esbuild's service process, unref'd and kept for the
  // module's lifetime. Each test file loads this module in a registry of its own, so a test runner that
  // keeps its process across files would keep one worker and one service per load: stop() ends both.
  try {
    esbuild.buildSync({
      entryPoints: [join(ROOT, entry)],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      packages: 'external',
      logLevel: 'error',
      outfile: file,
      absWorkingDir: ROOT
    })
  } finally {
    void esbuild.stop()
  }
  return { file, remove: () => rmSync(directory, { recursive: true, force: true }) }
}

/**
 * Runs a script in a fresh node, with the bundle as `lib` and `node_modules` resolvable.
 *
 * @param lib - The bundle the script loads.
 * @param script - Code that may use `lib`, the module's exports.
 * @param flags - Flags for node, such as `--disable-proto=delete`.
 * @returns What the process did.
 */
export function runNode(lib: Bundle, script: string, flags: readonly string[] = []): ChildResult {
  const result = spawnSync(
    process.execPath,
    [...flags, '-e', `const lib = require(${JSON.stringify(lib.file)});\n${script}`],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, NODE_PATH: join(ROOT, 'node_modules') },
      timeout: 30_000,
      killSignal: 'SIGKILL'
    }
  )
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

/** A scenario a batch runs: an export of the bundle, the JSON values it is called with, and its settle time. */
export interface ScenarioCall {
  readonly name: string
  readonly args?: readonly unknown[]
  /**
   * How long to wait after the scenario settles, so a rejection it left to a timer can still end
   * unhandled before its report. 50 ms when left out.
   */
  readonly settleMs?: number
}

/** What a scenario run by {@link runScenarios} ended with. */
export interface ScenarioOutcome {
  /**
   * What the scenario resolved with, `threw <message>` when it rejected, `left the realm changed: <keys>`
   * when a built-in it touched was not put back, or why nothing was reported.
   */
  readonly outcome: string
  /** The reason of every rejection that reached the process's own `unhandledRejection` event while it ran, as text. */
  readonly unhandled: readonly string[]
}

/** Marks a line of the child's output that carries a report; the library may log lines of its own. */
const REPORT = 'scenario-report:'

/** Names a scenario by its export and its arguments, the way a batch's outcomes are looked up. */
const scenarioKey = (name: string, args: readonly unknown[] = []): string =>
  JSON.stringify([name, args])

/**
 * The child's script. It reads `calls` and calls each scenario in turn, after the previous one and its
 * settle time are over, so a rejection is counted for the scenario that was running. The built-ins a
 * scenario plants on are held to a snapshot taken before the first one: a scenario that leaves one
 * changed is reported as such, or breaks the child before its report, and either way its test fails, so
 * no scenario runs in a realm another one left behind and passes on it.
 */
const BATCH = `
const { EventEmitter } = require('node:events')
const { types } = require('node:util')
const ownKeys = Reflect.ownKeys
const describe = Object.getOwnPropertyDescriptor
const same = Object.is
const timeout = setTimeout
const write = process.stdout.write.bind(process.stdout)
const stringify = JSON.stringify
// Every own key of these objects is held. Of the global object, only the members a scenario replaces:
// node adds keys of its own to it as it runs, such as a lazy fetch dispatcher, and \`node -e\` replaces
// its \`module\` binding.
const HELD = [
  ['Object', Object], ['Object.prototype', Object.prototype], ['Function.prototype', Function.prototype],
  ['Array.prototype', Array.prototype], ['Map.prototype', Map.prototype], ['Promise', Promise],
  ['Promise.prototype', Promise.prototype], ['Reflect', Reflect], ['Date', Date],
  ['performance', performance], ['AbortSignal.prototype', AbortSignal.prototype],
  ['EventEmitter.prototype', EventEmitter.prototype], ['util.types', types]
]
const GLOBALS = ['Promise', 'Object', 'Array', 'Map', 'setTimeout', 'clearTimeout', 'setImmediate', 'queueMicrotask']
const snapshot = () => [
  ...HELD.map(([label, object]) => [label, object, ownKeys(object).map((key) => [key, describe(object, key)]), true]),
  ['globalThis', globalThis, GLOBALS.map((key) => [key, describe(globalThis, key)]), false]
]
const BEFORE = snapshot()
const drift = () => {
  const changed = []
  for (let at = 0; at < BEFORE.length; at += 1) {
    const [label, object, before, whole] = BEFORE[at]
    if (whole && ownKeys(object).length !== before.length) changed[changed.length] = label + ' keys'
    for (let index = 0; index < before.length; index += 1) {
      const [key, was] = before[index]
      const now = describe(object, key)
      const fields = ['value', 'get', 'set', 'writable', 'enumerable', 'configurable']
      if (now === undefined || fields.some((field) => !same(was[field], now[field]))) {
        changed[changed.length] = label + '.' + String(key)
      }
    }
  }
  return changed.join(', ')
}
const text = (reason) => {
  try { return reason instanceof Error ? reason.message : String(reason) } catch { return 'unprintable' }
}
let unhandled = []
process.on('unhandledRejection', (reason) => { unhandled[unhandled.length] = text(reason) })
const next = (index) => {
  if (index === calls.length) {
    process.exit(0)
  }
  const call = calls[index]
  // An await, not a call of \`then\`: a scenario that leaves the realm changed still gets its report.
  ;(async () => {
    let outcome
    try {
      outcome = await lib[call.name](...call.args)
    } catch (error) {
      outcome = 'threw ' + text(error)
    }
    timeout(() => {
      const changed = drift()
      const report = { index, outcome: changed === '' ? outcome : 'left the realm changed: ' + changed, unhandled }
      unhandled = []
      write('\\n${REPORT}' + stringify(report) + '\\n')
      next(index + 1)
    }, call.settleMs)
  })()
}
next(0)
`

/**
 * Calls exported scenarios of the bundle, one after another, in one fresh node whose own `process`
 * listens for `unhandledRejection`, which a test worker cannot do: its `process` is a copy the runner
 * made, and a rejection never reaches a listener added to it. The listener only records: nothing is
 * absorbed.
 *
 * @param lib - A bundle whose exports are async functions resolving with a string.
 * @param calls - The scenarios, in the order they run.
 * @returns The outcome of each call, by its name and arguments.
 */
export function runScenarios(
  lib: Bundle,
  calls: readonly ScenarioCall[]
): Map<string, ScenarioOutcome> {
  const plain = calls.map((call) => ({
    name: call.name,
    args: call.args ?? [],
    settleMs: call.settleMs ?? 50
  }))
  const result = runNode(lib, `const calls = ${JSON.stringify(plain)}\n${BATCH}`)
  const reports = new Map<number, ScenarioOutcome>()
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith(REPORT)) {
      const { index, ...outcome } = JSON.parse(line.slice(REPORT.length)) as ScenarioOutcome & {
        index: number
      }
      reports.set(index, outcome)
    }
  }
  return new Map(
    plain.map((call, index) => [
      scenarioKey(call.name, call.args),
      reports.get(index) ?? {
        outcome: `no report, status ${String(result.status)}: ${result.stderr.trim()}`,
        unhandled: []
      }
    ])
  )
}

/** The outcomes of a suite's scenarios, run in one child for the enclosing `describe` block. */
export interface ScenarioBatch {
  /**
   * What a scenario of the batch ended with.
   *
   * @throws Error When the scenario with these arguments is not in the batch, or the batch has not run.
   */
  outcome(name: string, args?: readonly unknown[]): ScenarioOutcome
}

/**
 * Bundles `entry` and runs every scenario in `calls` in one child process before the block's tests,
 * then deletes the bundle. Each test reads and asserts the outcome of its own scenario.
 *
 * @param entry - A path relative to the repository root.
 * @param calls - Every scenario a test of the block reads.
 * @returns The batch.
 */
export function scenariosForSuite(entry: string, calls: readonly ScenarioCall[]): ScenarioBatch {
  let outcomes: Map<string, ScenarioOutcome> | undefined
  beforeAll(() => {
    const lib = bundle(entry)
    try {
      outcomes = runScenarios(lib, calls)
    } finally {
      lib.remove()
    }
  }, 30_000)
  return {
    outcome(name: string, args?: readonly unknown[]): ScenarioOutcome {
      const found = outcomes?.get(scenarioKey(name, args))
      if (found === undefined) {
        throw new Error(`${scenarioKey(name, args)} is not a scenario of the batch of ${entry}`)
      }
      return found
    }
  }
}

/** What a scenario ended with in the test's own process, and in the child of its batch. */
export interface BothOutcomes {
  /** What the scenario resolved with in this process, or `threw <message>`. */
  readonly inProcess: string
  /** What it resolved with in the child, and what ended unhandled there. */
  readonly child: ScenarioOutcome
}

/**
 * Runs a scenario in this process and reads its outcome in the batch's child, which reports unhandled
 * rejections. The in-process run is the one a mutation tool's per-test coverage records, since that
 * coverage never follows a child; the child is the only one that sees a rejection end unhandled. Both
 * runs are asserted, so neither exists only for coverage.
 *
 * @param local - The scenario module itself, as this process imports it.
 * @param batch - The batch that ran the same scenario in a child.
 * @param name - The export to call.
 * @param args - JSON values passed to it.
 * @param settleMs - How long to wait after the in-process run settles; see {@link ScenarioCall}.
 * @returns Both outcomes.
 */
export async function inBothProcesses(
  local: object,
  batch: ScenarioBatch,
  name: string,
  args: readonly unknown[] = [],
  settleMs = 50
): Promise<BothOutcomes> {
  const scenario = Reflect.get(local, name) as (...values: readonly unknown[]) => Promise<string>
  let inProcess: string
  try {
    inProcess = await scenario(...args)
  } catch (error) {
    inProcess = `threw ${error instanceof Error ? error.message : String(error)}`
  }
  // Work the run left to a timer settles inside this test, not inside the next one.
  await new Promise((resolve) => setTimeout(resolve, settleMs))
  return { inProcess, child: batch.outcome(name, args) }
}
