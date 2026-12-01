/**
 * @fileoverview Holds the `./testing` subpath out of every runtime entry of the package. The storage
 * contract it ships runs in a consumer's spec, which is what lets it use what the library's own code
 * may not (the realm-root baseline exempts its `Promise.all` on that ground): an entry that imported
 * it, by a relative path or by the package's own name, would put that code in a production bundle.
 * Each entry named in `exports` is bundled with esbuild and its import graph read from the metafile.
 * @layer test
 */

import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

import { BUILD_TOOL_PACKAGE } from '../server/__tests__/real-process.fixture'

interface MetafileImport {
  readonly path: string
  readonly external?: boolean
}

interface Metafile {
  readonly inputs: Readonly<Record<string, { readonly imports: readonly MetafileImport[] }>>
}

const ROOT = resolve(__dirname, '../..')
const PACKAGE = createRequire(__filename)(join(ROOT, 'package.json')) as {
  readonly name: string
  readonly exports: Readonly<Record<string, { readonly import?: { readonly default: string } }>>
}
const esbuild = createRequire(BUILD_TOOL_PACKAGE)('esbuild') as {
  buildSync(options: Record<string, unknown>): { metafile: Metafile }
  stop(): Promise<void>
}

/** Every entry of `exports` that is code, as its source file, by subpath. */
const ENTRIES: ReadonlyArray<readonly [string, string]> = Object.entries(PACKAGE.exports).flatMap(
  ([subpath, target]) => {
    const built = target.import?.default
    return built === undefined
      ? []
      : [[subpath, built.replace(/^\.\/dist\/(.+)\.mjs$/, 'src/$1.ts')] as const]
  }
)

/**
 * Bundles a source entry and lists what it reaches: every source file it takes in, and the package
 * names it leaves external.
 *
 * @param entry - A path relative to the repository root.
 * @returns The files and the external import paths.
 */
function reach(entry: string): { readonly files: string[]; readonly external: string[] } {
  try {
    const { metafile } = esbuild.buildSync({
      entryPoints: [join(ROOT, entry)],
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      logLevel: 'error',
      write: false,
      metafile: true,
      outdir: join(ROOT, 'dist'),
      absWorkingDir: ROOT
    })
    const inputs = Object.values(metafile.inputs)
    return {
      files: Object.keys(metafile.inputs),
      external: inputs.flatMap((input) =>
        input.imports.filter((found) => found.external === true).map((found) => found.path)
      )
    }
  } finally {
    void esbuild.stop()
  }
}

const TESTING_ENTRY = `${PACKAGE.name}/testing`

describe('the ./testing subpath', () => {
  it('should be an entry of exports, so the list of runtime entries below excludes something real', () => {
    expect(ENTRIES.map(([subpath]) => subpath)).toContain('./testing')
  })

  it('should be seen by the check when an entry does reach it', () => {
    const { files } = reach('src/testing/index.ts')

    expect(files.filter((file) => file.startsWith('src/testing/'))).not.toStrictEqual([])
  })

  it.each(ENTRIES.filter(([subpath]) => subpath !== './testing'))(
    'should not be reached from the runtime entry %s',
    (_subpath, source) => {
      const { files, external } = reach(source)

      expect(files.filter((file) => file.startsWith('src/testing/'))).toStrictEqual([])
      expect(external.filter((path) => path.startsWith(TESTING_ENTRY))).toStrictEqual([])
      expect(files).toContain(source)
    }
  )
})
