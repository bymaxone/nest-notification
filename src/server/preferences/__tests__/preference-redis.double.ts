/**
 * @fileoverview In-process double of the two Lua scripts `RedisNotificationPreferenceStore` runs.
 * The scripts themselves are proven against a real Redis in `test/redis/`.
 * @layer test
 */

import type { RedisPreferenceLike } from '../redis-preference.store'

const MICROSECONDS_PER_MILLISECOND = 1000

/** Each `eval` runs with no await inside, as a script runs alone on the server. */
export class RedisDouble implements RedisPreferenceLike {
  private readonly rows = new Map<string, { version: string; data: string }>()
  private clock = 0

  keys(): IterableIterator<string> {
    return this.rows.keys()
  }

  corrupt(key: string, data: string): void {
    this.rows.set(key, { version: '1', data })
  }

  async del(key: string): Promise<number> {
    return this.rows.delete(key) ? 1 : 0
  }

  async eval(script: string, _numKeys: number, ...args: Array<string | number>): Promise<unknown> {
    const [key, expected, data] = args.map(String) as [string, string, string]
    const row = this.rows.get(key)
    if (script.includes("redis.call('DEL'")) {
      return row !== undefined && String(row.version) === expected && this.rows.delete(key) ? 1 : 0
    }
    if (script.includes('HMGET')) {
      return [row?.version ?? null, row?.data ?? null]
    }
    if (expected === '' ? row !== undefined : row?.version !== expected) {
      return 0
    }
    this.clock = Math.max(Date.now() * MICROSECONDS_PER_MILLISECOND, this.clock + 1)
    const version = expected === '' ? this.clock : Number(expected) + 1
    this.rows.set(key, { version: String(version), data })
    return 1
  }
}
