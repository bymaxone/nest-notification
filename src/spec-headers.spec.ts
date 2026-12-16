/**
 * @fileoverview Holds every tracked test file to the header AGENTS.md asks of a source file: an
 * opening block comment that states its purpose (`@fileoverview`) and its layer (`@layer`). The
 * rule is read from the tracked files, so a new spec that skips the header fails here and not in a
 * review.
 * @layer tests
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(__dirname, '..')

/** Git exports `GIT_DIR` to a hook; a child that inherits it would work in that repository. */
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
)

/** The leading block comment of a file, or an empty string when the file does not open with one. */
function leadingComment(text: string): string {
  const match = /^\s*\/\*\*[\s\S]*?\*\//.exec(text)
  return match === null ? '' : match[0]
}

/** The tags a header lacks, in the order the rule lists them. */
function missingTags(header: string): string[] {
  return ['@fileoverview', '@layer'].filter((tag) => !header.includes(tag))
}

/** Whether the comment that follows the header is a second `@fileoverview` block. */
function repeatsHeader(text: string): boolean {
  return leadingComment(text.slice(leadingComment(text).length)).includes('@fileoverview')
}

/** Tracked test files under `src/` and `test/`: unit, e2e, redis e2e and type specs. */
function trackedTestFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--', 'src', 'test'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: ENV,
    timeout: 60_000,
    killSignal: 'SIGKILL'
  })
  return out
    .split('\0')
    .filter((path) => /(?:\.|-)spec\.tsx?$/.test(path) || path.endsWith('.test-d.ts'))
}

describe('test file headers', () => {
  it('reads the header of a file that opens with a block comment and of one that does not', () => {
    expect(leadingComment('/**\n * @fileoverview a\n */\nimport x')).toContain('@fileoverview')
    expect(leadingComment('import x\n/** @fileoverview a */')).toBe('')
  })

  it('names the tag a header lacks, and none for a complete one', () => {
    expect(missingTags('/** @fileoverview a @layer b */')).toEqual([])
    expect(missingTags('/** @fileoverview a */')).toEqual(['@layer'])
    expect(missingTags('')).toEqual(['@fileoverview', '@layer'])
  })

  it('tells a header that is stated twice from one that is stated once', () => {
    const header = '/**\n * @fileoverview a\n * @layer b\n */\n'
    expect(repeatsHeader(`${header}\n${header}import x`)).toBe(true)
    expect(repeatsHeader(`${header}\n/** Notes on x. */\nimport x`)).toBe(false)
    expect(repeatsHeader(`${header}import x`)).toBe(false)
  })

  it('finds the kinds of test file it is meant to check', () => {
    const files = trackedTestFiles()
    expect(files).toContain('src/spec-headers.spec.ts')
    expect(files.some((path) => path.endsWith('.e2e-spec.ts'))).toBe(true)
    expect(files.some((path) => path.endsWith('.test-d.ts'))).toBe(true)
  })

  it('opens every tracked test file with a @fileoverview and a @layer tag', () => {
    const missing = trackedTestFiles().flatMap((path) => {
      const lacking = missingTags(leadingComment(readFileSync(join(ROOT, path), 'utf8')))
      return lacking.length === 0 ? [] : [`${path}: no ${lacking.join(' or ')}`]
    })
    expect(missing).toEqual([])
  })

  it('states the header of every tracked test file once', () => {
    const repeated = trackedTestFiles().filter((path) =>
      repeatsHeader(readFileSync(join(ROOT, path), 'utf8'))
    )
    expect(repeated).toEqual([])
  })
})
