/**
 * @fileoverview Holds that every constructor parameter the container fills names its token: the build
 * emits no parameter types, so an `@Optional()` one without `@Inject` is silently left undefined.
 * @layer infrastructure
 */

import 'reflect-metadata'
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

import { InboxService } from './inbox/inbox.service'

const ROOT = __dirname

const sources = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path)
    return /(?<!\.spec|\.d)\.ts$/.test(entry.name) ? [path] : []
  })

/** The positions a parameter decorator was put on, under Nest's metadata key. */
const positions = (key: string, target: object): number[] =>
  ((Reflect.getMetadata(key, target) ?? []) as Array<number | { index: number }>).map((entry) =>
    typeof entry === 'number' ? entry : entry.index
  )

describe('constructor parameters the container fills', () => {
  // A parameter marked optional says it is injected, so one without a token is a lost injection.
  it('names the token of every optional one', async () => {
    const seen: string[] = []
    const lost: string[] = []
    for (const file of sources(ROOT)) {
      const exported = Object.values((await import(file)) as Record<string, unknown>)
      for (const value of exported) {
        if (typeof value !== 'function') continue
        const optional = positions('optional:paramtypes', value)
        const named = new Set(positions('self:paramtypes', value))
        if (optional.length > 0) seen.push(value.name)
        for (const index of optional) {
          if (!named.has(index)) lost.push(`${relative(ROOT, file)} parameter ${index}`)
        }
      }
    }

    expect(seen).toContain(InboxService.name)
    expect(lost).toEqual([])
  })
})
