/**
 * @fileoverview Every synchronous child process a spec, fixture or script starts is bounded.
 * @layer test
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..')
const SYNC_CALLS = ['spawnSync', 'execFileSync', 'execSync']
const CALL = new RegExp(`\\b(?:${SYNC_CALLS.join('|')})\\(`, 'g')

/** Source files under a directory, recursively, that can start a child process. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(ts|mjs)$/.test(entry.name) ? [path] : []
  })
}

/** The text of the call whose opening parenthesis ends at `from`, up to its matching close. */
function callText(text: string, from: number): string {
  let depth = 1
  let quote = ''
  let end = from
  while (depth > 0 && end < text.length) {
    const char = text.charAt(end)
    if (quote !== '') {
      if (char === '\\') end += 1
      else if (char === quote) quote = ''
    } else if (char === "'" || char === '"' || char === '`') quote = char
    else if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    end += 1
  }
  return text.slice(from, end)
}

/** `path:line` of every synchronous child-process call that lacks a timeout or a kill signal. */
function unbounded(): string[] {
  const found: string[] = []
  for (const path of [...sources(join(ROOT, 'scripts')), ...sources(join(ROOT, 'src'))]) {
    if (path === __filename) continue
    const text = readFileSync(path, 'utf8')
    for (const match of text.matchAll(CALL)) {
      const call = callText(text, match.index + match[0].length)
      const bounded =
        (/\btimeout\b/.test(call) && /\bkillSignal\b/.test(call)) || call.includes('CHILD_LIMITS')
      if (!bounded) {
        const line = text.slice(0, match.index).split('\n').length
        found.push(`${path.slice(ROOT.length + 1)}:${line}`)
      }
    }
  }
  return found
}

describe('child process limits', () => {
  it('should bound every synchronous child process with a timeout and a kill signal', () => {
    // A child that outlives its limit must be killed, or a hung tool holds the whole run.
    expect(unbounded()).toStrictEqual([])
  })
})
