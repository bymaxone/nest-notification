/**
 * @fileoverview Holds the real-process fixture to what it depends on and what it must leave behind:
 * the bundler it uses resolves in a plain node, which is what a strict install in CI gives it, and a
 * bundle leaves no esbuild service process running once it is built.
 * @layer test
 */

import { spawnSync } from 'node:child_process'

import { BUILD_TOOL_PACKAGE, bundle } from './real-process.fixture'

/**
 * Lists the esbuild service processes this process started and that are still running.
 *
 * @returns Their process ids.
 */
function esbuildServices(): string[] {
  const result = spawnSync('pgrep', ['-P', String(process.pid), '-f', 'esbuild --service'], {
    encoding: 'utf8'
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
      { encoding: 'utf8' }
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
