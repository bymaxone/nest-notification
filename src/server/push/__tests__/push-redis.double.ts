/**
 * @fileoverview In-process double of the Redis scripts `RedisPushDeviceStore` runs.
 * @layer test
 */

import type { RedisPushDeviceLike } from '../redis-push-device.store'

type Hash = Map<string, string>

/** One `eval` the store made. */
export interface ScriptCall {
  keys: string[]
  args: string[]
}

/** What Redis reads of a string it was sent: UTF-8, where a lone surrogate becomes U+FFFD. */
const wire = (value: string): string => Buffer.from(value, 'utf8').toString('utf8')

/** Runs each script's rule over maps, told apart by the commands the script holds. */
export class PushRedisDouble implements RedisPushDeviceLike {
  readonly calls: ScriptCall[] = []
  readonly hashes = new Map<string, Hash>()
  readonly sets = new Map<string, Map<string, number>>()

  async eval(script: string, numKeys: number, ...rest: Array<string | number>): Promise<unknown> {
    const values = rest.map((value) => wire(String(value)))
    const keys = values.slice(0, numKeys)
    const args = values.slice(numKeys)
    this.calls.push({ keys, args })
    if (script.includes("'ZRANGE'")) return this.upsert(keys, args)
    if (script.includes("'ZREVRANGE'")) return this.list(keys)
    if (script.includes("'HVALS'")) return this.total(keys)
    if (script.includes('tonumber(ARGV[2]) == 0')) return this.setTotal(keys, args)
    if (script.includes("redis.call('ZREM', KEYS[4]")) return this.drop(keys, args)
    if (script.includes("'ZCARD'")) return this.set(keys[0] as string).size
    if (script.includes("'HLEN'")) return this.hash(keys[0] as string).size
    throw new Error('The double does not know this script')
  }

  hash(key: string): Hash {
    const held = this.hashes.get(key) ?? new Map<string, string>()
    this.hashes.set(key, held)
    return held
  }

  private set(key: string): Map<string, number> {
    const held = this.sets.get(key) ?? new Map<string, number>()
    this.sets.set(key, held)
    return held
  }

  private ranked(key: string): string[] {
    return [...this.set(key)]
      .sort(([a, left], [b, right]) => left - right || (a < b ? -1 : 1))
      .map(([token]) => token)
  }

  private upsert(keys: string[], args: string[]): unknown[] {
    const [owners, bodies, registered, mine, previous] = keys as [
      string,
      string,
      string,
      string,
      string
    ]
    const [member, userId, expected, body, lastSeenAt, registeredAt, max] = args as [
      string,
      string,
      string,
      string,
      string,
      string,
      string
    ]
    const owner = this.hash(owners).get(member)
    if (owner !== undefined && owner !== userId && owner !== expected) return [-1, owner]
    const isNew = owner === userId ? 0 : 1
    if (isNew === 1 && owner !== undefined) this.set(previous).delete(member)
    let excess = this.set(mine).size - Number(max) + 1 - (this.set(mine).has(member) ? 1 : 0)
    for (const held of this.ranked(mine)) {
      if (excess <= 0) break
      if (held === member) continue
      this.set(mine).delete(held)
      for (const key of [owners, bodies, registered]) this.hash(key).delete(held)
      excess -= 1
    }
    this.hash(owners).set(member, userId)
    this.hash(bodies).set(member, body)
    if (isNew === 1) this.hash(registered).set(member, registeredAt)
    this.set(mine).set(member, Number(lastSeenAt))
    return [isNew, this.hash(owners).size]
  }

  private drop(keys: string[], args: string[]): unknown[] {
    const [owners, bodies, registered, mine] = keys as [string, string, string, string]
    const [token, expected] = args as [string, string]
    const owner = this.hash(owners).get(token)
    if (owner === undefined) return [0, this.hash(owners).size]
    if (owner !== expected) return [-1, owner]
    this.set(mine).delete(token)
    for (const key of [owners, bodies, registered]) this.hash(key).delete(token)
    return [1, this.hash(owners).size]
  }

  private list(keys: string[]): unknown[] {
    const [mine, bodies, registered] = keys as [string, string, string]
    return this.ranked(mine)
      .reverse()
      .flatMap((token) => [token, this.hash(bodies).get(token), this.hash(registered).get(token)])
  }

  private setTotal(keys: string[], args: string[]): number {
    const [digest, count] = args as [string, string]
    const held = this.hash(keys[0] as string)
    if (Number(count) === 0) held.delete(digest)
    else held.set(digest, count)
    return 1
  }

  private total(keys: string[]): number {
    return [...this.hash(keys[0] as string).values()].reduce((sum, n) => sum + Number(n), 0)
  }
}
