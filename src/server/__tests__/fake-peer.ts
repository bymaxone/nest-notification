/**
 * @fileoverview Stands in for a package the code imports by name (an optional peer such as
 * `nodemailer`, or this package's own name) inside a child process that `real-process.fixture` runs,
 * where no test runner maps a module: the specifier resolves, for both `require` and `import()`, to
 * the exports a scenario hands over.
 * @layer test
 */

import { registerHooks } from 'node:module'

/**
 * Makes `specifier` resolve to `exports` in this process.
 *
 * @param specifier - The bare specifier the library imports, such as `nodemailer`.
 * @param exports - What the import yields; its own keys are the module's named exports.
 */
export function fakePeer(specifier: string, exports: object): void {
  const url = `fake-peer:${specifier}`
  const slot = Symbol.for(url)
  Object.defineProperty(globalThis, slot, { value: exports, configurable: true })
  // One `exports.<name> =` line per export: an `import()` of a CommonJS module finds its named
  // exports only in assignments of that form.
  const source = [
    `const peer = globalThis[Symbol.for(${JSON.stringify(url)})]`,
    ...Object.keys(exports).map((name) => `exports.${name} = peer.${name}`)
  ].join('\n')
  registerHooks({
    resolve: (request, context, next) =>
      request === specifier
        ? { url, format: 'commonjs', shortCircuit: true }
        : next(request, context),
    load: (requested, context, next) =>
      requested === url
        ? { format: 'commonjs', source, shortCircuit: true }
        : next(requested, context)
  })
}
