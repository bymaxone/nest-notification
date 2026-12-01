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
      timeout: 30_000
    }
  )
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

/**
 * Bundles `entry` once for the enclosing `describe` block and deletes the bundle after it.
 *
 * @param entry - A path relative to the repository root.
 * @returns A function that gives the bundle while the block's tests run.
 * @throws Error When called outside the block's tests, before the bundle exists.
 */
export function bundledForSuite(entry: string): () => Bundle {
  let lib: Bundle | undefined
  beforeAll(() => {
    lib = bundle(entry)
  })
  afterAll(() => {
    lib?.remove()
  })
  return () => {
    if (lib === undefined) {
      throw new Error(`${entry} is bundled only while the tests of its block run`)
    }
    return lib
  }
}

/** What a scenario run by {@link runScenario} ended with. */
export interface ScenarioOutcome {
  /** What the scenario resolved with, `threw <message>` when it rejected, or why nothing was reported. */
  readonly outcome: string
  /** The reason of every rejection that reached the process's own `unhandledRejection` event, as text. */
  readonly unhandled: readonly string[]
}

/** Marks the line of the child's output that carries its report; the library may log lines of its own. */
const REPORT = 'scenario-report:'

/**
 * Calls an exported scenario of the bundle in a fresh node whose own `process` listens for
 * `unhandledRejection`, which a test worker cannot do: its `process` is a copy the runner made, and a
 * rejection never reaches a listener added to it. The listener only records: nothing is absorbed.
 *
 * @param lib - A bundle whose exports are async functions resolving with a string.
 * @param name - The export to call.
 * @param args - JSON values passed to it.
 * @param settleMs - How long to wait after the scenario settles, so a rejection it left to a timer can
 *   still end unhandled before the report.
 * @returns The scenario's outcome and the unhandled rejections.
 */
export function runScenario(
  lib: Bundle,
  name: string,
  args: readonly unknown[] = [],
  settleMs = 50
): ScenarioOutcome {
  const script = `
const unhandled = []
const text = (reason) => {
  try { return reason instanceof Error ? reason.message : String(reason) } catch { return 'unprintable' }
}
process.on('unhandledRejection', (reason) => { unhandled.push(text(reason)) })
const report = (outcome) => setTimeout(() => {
  process.stdout.write('\\n${REPORT}' + JSON.stringify({ outcome, unhandled }) + '\\n')
  process.exit(0)
}, ${String(settleMs)})
// An await, not a call of \`then\`: a scenario that leaves the realm changed still gets its report.
;(async () => {
  try {
    report(await lib[${JSON.stringify(name)}](...${JSON.stringify(args)}))
  } catch (error) {
    report('threw ' + text(error))
  }
})()
`
  const result = runNode(lib, script)
  const line = result.stdout.split('\n').find((candidate) => candidate.startsWith(REPORT))
  if (line === undefined) {
    return {
      outcome: `no report, status ${String(result.status)}: ${result.stderr.trim()}`,
      unhandled: []
    }
  }
  return JSON.parse(line.slice(REPORT.length)) as ScenarioOutcome
}

/** What a scenario ended with in the test's own process, and in a child by {@link runScenario}. */
export interface BothOutcomes {
  /** What the scenario resolved with in this process, or `threw <message>`. */
  readonly inProcess: string
  /** What it resolved with in the child, and what ended unhandled there. */
  readonly child: ScenarioOutcome
}

/**
 * Runs a scenario in this process and then in a child that reports unhandled rejections. The
 * in-process run is the one a mutation tool's per-test coverage records, since that coverage never
 * follows a child; the child is the only one that sees a rejection end unhandled. Both runs are
 * asserted, so neither exists only for coverage.
 *
 * @param local - The scenario module itself, as this process imports it.
 * @param lib - The bundle of the same module.
 * @param name - The export to call.
 * @param args - JSON values passed to it.
 * @param settleMs - How long to wait after each run settles; see {@link runScenario}.
 * @returns Both outcomes.
 */
export async function inBothProcesses(
  local: object,
  lib: Bundle,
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
  return { inProcess, child: runScenario(lib, name, args, settleMs) }
}
