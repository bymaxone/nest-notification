/**
 * @fileoverview Holds the real-process fixture to what it depends on and what it must leave behind:
 * the bundler it uses resolves in a plain node, which is what a strict install in CI gives it, and a
 * bundle leaves no esbuild service process running once it is built. A scenario batch reports every
 * breach of its rules: a held built-in left changed fails that scenario and the later ones, a rejection
 * left unhandled counts for its own scenario only, and a child that exits fails what had not reported.
 * @layer test
 */

import { spawnSync } from 'node:child_process'

import { BUILD_TOOL_PACKAGE, bundle, scenariosForSuite } from './real-process.fixture'

/**
 * Lists the esbuild service processes this process started and that are still running.
 *
 * @returns Their process ids.
 */
function esbuildServices(): string[] {
  const result = spawnSync('pgrep', ['-P', String(process.pid), '-f', 'esbuild --service'], {
    encoding: 'utf8',
    timeout: 120_000,
    killSignal: 'SIGKILL'
  })
  return result.stdout.split('\n').filter((line) => line !== '')
}

describe('the real-process fixture', () => {
  it('should resolve the bundler from the build tool in a plain node, without the test runner', () => {
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        `const { createRequire } = require('node:module')
         const esbuild = createRequire(${JSON.stringify(BUILD_TOOL_PACKAGE)})('esbuild')
         process.stdout.write(typeof esbuild.buildSync)`
      ],
      { encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL' }
    )

    expect(result.stdout).toBe('function')
  })

  it('should leave no esbuild service process running after a bundle is built', async () => {
    const lib = bundle('src/server/utils/realm-root.ts')
    lib.remove()

    // The service ends once the worker that hosts it is terminated, which completes asynchronously.
    const deadline = Date.now() + 5_000
    while (esbuildServices().length > 0 && Date.now() < deadline) {
      await new Promise((settle) => setTimeout(settle, 50))
    }

    expect(esbuildServices()).toStrictEqual([])
  })
})

const GUARD_SCENARIOS = 'src/server/__tests__/realm-guard.scenarios.ts'

describe('a scenario batch, when a scenario leaves a held built-in changed', () => {
  const batch = scenariosForSuite(GUARD_SCENARIOS, [
    { name: 'clean', args: ['before'] },
    { name: 'changeHeldPrototype' },
    { name: 'clean', args: ['after'] }
  ])

  it('should report the scenarios before it as they ended', () => {
    expect(batch.outcome('clean', ['before'])).toStrictEqual({ outcome: 'before', unhandled: [] })
  })

  it('should fail that scenario with the key it changed', () => {
    expect(batch.outcome('changeHeldPrototype')).toStrictEqual({
      outcome: 'left the realm changed: Map.prototype.set',
      unhandled: []
    })
  })

  it('should fail every later scenario of the batch, which ran in the changed realm', () => {
    expect(batch.outcome('clean', ['after'])).toStrictEqual({
      outcome: 'left the realm changed: Map.prototype.set',
      unhandled: []
    })
  })
})

describe('a scenario batch, when a scenario leaves a held global changed', () => {
  const batch = scenariosForSuite(GUARD_SCENARIOS, [{ name: 'changeHeldGlobal' }])

  it('should fail that scenario with the global it changed', () => {
    expect(batch.outcome('changeHeldGlobal').outcome).toBe(
      'left the realm changed: globalThis.setTimeout'
    )
  })
})

describe('a scenario batch, when a scenario leaves a held module object changed', () => {
  const batch = scenariosForSuite(GUARD_SCENARIOS, [{ name: 'changeUtilTypes' }])

  it('should fail that scenario with the member it changed', () => {
    expect(batch.outcome('changeUtilTypes').outcome).toBe(
      'left the realm changed: util.types.isPromise'
    )
  })
})

describe('a scenario batch, when a scenario leaves a rejection unhandled', () => {
  const batch = scenariosForSuite(GUARD_SCENARIOS, [
    { name: 'leaveRejection' },
    { name: 'clean', args: ['next'] }
  ])

  it('should count the rejection for the scenario that left it', () => {
    expect(batch.outcome('leaveRejection')).toStrictEqual({
      outcome: 'left a rejection',
      unhandled: ['left unhandled']
    })
  })

  it('should not count it again for the next scenario', () => {
    expect(batch.outcome('clean', ['next'])).toStrictEqual({ outcome: 'next', unhandled: [] })
  })
})

describe('a scenario batch, when a scenario ends the child', () => {
  const batch = scenariosForSuite(GUARD_SCENARIOS, [
    { name: 'clean', args: ['before'] },
    { name: 'exitChild' },
    { name: 'clean', args: ['after'] }
  ])

  it('should report the scenarios before it as they ended', () => {
    expect(batch.outcome('clean', ['before']).outcome).toBe('before')
  })

  it('should fail that scenario and every later one with the exit status', () => {
    expect(batch.outcome('exitChild').outcome).toMatch(/^no report, status 3/)
    expect(batch.outcome('clean', ['after']).outcome).toMatch(/^no report, status 3/)
  })
})

describe('a scenario batch, when a test reads a scenario it did not batch', () => {
  const batch = scenariosForSuite(GUARD_SCENARIOS, [{ name: 'clean', args: ['only'] }])

  it('should throw instead of returning an outcome', () => {
    expect(() => batch.outcome('clean', ['other'])).toThrow(
      '["clean",["other"]] is not a scenario of the batch of src/server/__tests__/realm-guard.scenarios.ts'
    )
  })
})
