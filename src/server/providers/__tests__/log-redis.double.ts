/**
 * @fileoverview In-process double of the Lua scripts `RedisNotificationLogRepository` runs. The
 * scripts themselves are proven against a real Redis in `test/redis/`.
 * @layer test
 */

import type { RedisNotificationLogLike } from '../redis-notification-log.repository'

/** Each `eval` runs with no await inside, as a script runs alone on the server. */
export class LogRedisDouble implements RedisNotificationLogLike {
  readonly lists = new Map<string, string[]>()
  readonly expiry = new Map<string, number>()
  readonly calls: { script: string; keys: string[]; args: string[] }[] = []
  private seq = 0

  async eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown> {
    const all = args.map(String)
    const keys = all.slice(0, numKeys)
    const argv = all.slice(numKeys)
    this.calls.push({ script, keys, args: argv })
    if (script.includes('LPUSH') && numKeys === 2) {
      const [body = '', cap = '', ttl = ''] = argv
      this.seq += 1
      this.push(keys[1] as string, `${this.seq}:${body}`, Number(cap), Number(ttl))
      return this.seq
    }
    if (script.includes('LPUSH')) {
      const [body = '', tenantCap = '', platformCap = '', ttl = ''] = argv
      this.seq += 1
      const element = `${this.seq}:${body}`
      this.push(keys[1] as string, element, Number(tenantCap), Number(ttl))
      this.push(keys[2] as string, element, Number(platformCap), Number(ttl))
      return this.seq
    }
    if (script.includes('LRANGE')) {
      return [String(this.seq), ...(this.lists.get(keys[0] as string) ?? [])]
    }
    throw new Error('the double knows no such script')
  }

  private push(key: string, element: string, cap: number, ttl: number): void {
    const list = [element, ...(this.lists.get(key) ?? [])].slice(0, cap)
    this.lists.set(key, list)
    this.expiry.set(key, ttl)
  }
}
