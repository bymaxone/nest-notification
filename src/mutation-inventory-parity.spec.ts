/**
 * @fileoverview Pins the Stryker ignore list to the inventory exempt list: a spec the mutation run leaves out is named,
 * with a reason, in `scripts/mutation-inventory.exempt.json`.
 *
 * The cold `Mutation (full)` run ends with an inventory step that fails when a
 * unit test did not run in it and its file is not exempt. A spec added to `testPathIgnorePatterns` of
 * `jest.stryker.config.ts` and not to the exempt list therefore costs a whole cold run (about 75
 * minutes) before anything says so; this spec says so in seconds. It reads the Stryker configuration and
 * the JSON, and runs no other code of the package.
 * @layer tests
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..')

const EXEMPT = (
  JSON.parse(readFileSync(join(ROOT, 'scripts/mutation-inventory.exempt.json'), 'utf8')) as Array<{
    file: string
    reason: string
  }>
).map((entry) => entry.file)

/**
 * The patterns the Stryker configuration writes into `testPathIgnorePatterns`, read from its text: the
 * file imports the base configuration by a `.ts` path, which this suite's compiler does not accept.
 * The default `/node_modules/` is not one of them, and `<rootDir>` (which is `src`) is dropped.
 */
const CONFIG = readFileSync(join(ROOT, 'jest.stryker.config.ts'), 'utf8')
const LIST = /testPathIgnorePatterns:\s*\[([\s\S]*?)\n\s*\]/.exec(CONFIG)?.[1] ?? ''
const ADDED = [...LIST.matchAll(/'((?:\\.|[^'\\])*)'/g)]
  .map((match) => (match[1] ?? '').replaceAll('\\\\', '\\'))
  .filter((pattern) => pattern !== '/node_modules/')
  // Jest's rootDir is `src`, so a pattern starting at it is matched against the path under `src`.
  .map((pattern) => pattern.replace('<rootDir>', ''))

/**
 * Every spec under `src`, as a path from the repository root. Stryker runs Jest with
 * `--findRelatedTests`, which selects a spec only through the modules it imports, so a spec that
 * imports no module of the package is never run by the mutation run.
 */
const SPECS = readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.spec.ts'))
  .map((file) => `src/${file}`)

/** Whether the spec names a module of the package: a relative import that is not a spec or a fixture. */
function importsPackageModule(file: string): boolean {
  const text = readFileSync(join(ROOT, file), 'utf8')
  return [...text.matchAll(/(?:from|require\(|jest\.mock\()\s*'(\.[^']*)'/g)].some(
    (match) => !/(?:__tests__|\.spec$)/.test(match[1] ?? '')
  )
}

describe('the Stryker ignore list and the inventory exempt list', () => {
  /*
   * Given the patterns jest.stryker.config.ts adds to testPathIgnorePatterns
   * When each is matched, as Jest matches it, against the path of every exempt spec
   * Then every pattern matches at least one exempt entry
   */
  it('names every spec the Stryker run ignores in the exempt list', () => {
    const unlisted = ADDED.filter(
      (pattern) => !EXEMPT.some((file) => new RegExp(pattern).test(file.replace(/^src(?=\/)/, '')))
    )

    expect(unlisted).toStrictEqual([])
  })

  /*
   * Given the same patterns
   * When the list of them is read
   * Then it is not empty, so the row above judges something
   */
  it('reads at least one added pattern', () => {
    expect(ADDED.length).toBeGreaterThan(0)
  })

  /*
   * Given every spec under src
   * When one imports no module of the package, so the related-test lookup can never select it
   * Then it is named in the exempt list, whether or not the Stryker configuration ignores it
   */
  it('exempts every spec that imports no module of the package', () => {
    const unexempt = SPECS.filter((file) => !importsPackageModule(file) && !EXEMPT.includes(file))

    expect(unexempt).toStrictEqual([])
  })

  /*
   * Given the scan of src for specs
   * When it is read
   * Then it found the suite, so the row above judges something
   */
  it('finds the specs it judges', () => {
    expect(SPECS.length).toBeGreaterThan(50)
  })
})
