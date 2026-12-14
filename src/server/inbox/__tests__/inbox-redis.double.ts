/**
 * @fileoverview In-process double of the Lua scripts `RedisInboxStore` runs. The scripts themselves
 * are proven against a real Redis in `test/redis/`.
 * @layer test
 */

import type { RedisInboxLike } from '../redis-inbox.store'

interface Inbox {
  /** Creation time by id. */
  ids: Map<string, number>
  items: Map<string, string>
  read: Map<string, string>
}

/** The ids created at or after `oldest`, in ascending order. */
function since(inbox: Inbox, oldest: number): string[] {
  return [...inbox.ids.keys()].filter((id) => (inbox.ids.get(id) as number) >= oldest).sort()
}

function drop(inbox: Inbox, ids: readonly string[]): void {
  for (const id of ids) {
    inbox.ids.delete(id)
    inbox.items.delete(id)
    inbox.read.delete(id)
  }
}

function append(inbox: Inbox, args: string[]): number {
  const [id, createdAt, body, readAt, maxItems, , oldest] = args as [
    string,
    string,
    string,
    string,
    string,
    string,
    string
  ]
  inbox.ids.set(id, Number(createdAt))
  inbox.items.set(id, body)
  if (readAt !== '') {
    inbox.read.set(id, readAt)
  } else {
    inbox.read.delete(id)
  }
  drop(
    inbox,
    [...inbox.ids.keys()].filter((held) => (inbox.ids.get(held) as number) < Number(oldest))
  )
  const kept = since(inbox, -Infinity)
  drop(inbox, kept.slice(0, Math.max(0, kept.length - Number(maxItems))))
  return 1
}

function list(inbox: Inbox, args: string[]): string[] {
  const [limit, beforeId, unreadOnly, notBefore] = args as [string, string, string, string]
  return since(inbox, Number(notBefore))
    .reverse()
    .filter((id) => beforeId === '' || id < beforeId)
    .filter((id) => unreadOnly !== '1' || !inbox.read.has(id))
    .slice(0, Number(limit))
    .flatMap((id) => [inbox.items.get(id) as string, inbox.read.get(id) ?? ''])
}

function mark(inbox: Inbox, args: string[]): number {
  const [at, notBefore, ...wanted] = args as [string, string, ...string[]]
  const visible = since(inbox, Number(notBefore))
  const ids = wanted.length === 0 ? visible : wanted.filter((id) => visible.includes(id))
  let changed = 0
  for (const id of ids) {
    if (!inbox.read.has(id)) {
      inbox.read.set(id, at)
      changed += 1
    }
  }
  return changed
}

/** Each `eval` runs with no await inside, as a script runs alone on the server. */
export class InboxRedisDouble implements RedisInboxLike {
  private readonly inboxes = new Map<string, Inbox>()
  readonly calls: { keys: string[]; args: string[] }[] = []

  corrupt(data: string): void {
    for (const inbox of this.inboxes.values()) {
      for (const id of inbox.items.keys()) {
        inbox.items.set(id, data)
      }
    }
  }

  async eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown> {
    const all = args.map(String)
    const keys = all.slice(0, numKeys)
    const argv = all.slice(numKeys)
    this.calls.push({ keys, args: argv })
    const inbox = this.inboxes.get(keys[0] as string) ?? {
      ids: new Map(),
      items: new Map(),
      read: new Map()
    }
    this.inboxes.set(keys[0] as string, inbox)
    if (script.includes('ZADD')) {
      return append(inbox, argv)
    }
    if (script.includes('ZREVRANGEBYSCORE')) {
      return list(inbox, argv)
    }
    if (script.includes('HSETNX')) {
      return mark(inbox, argv)
    }
    if (script.includes('HEXISTS')) {
      return since(inbox, Number(argv[0])).filter((id) => !inbox.read.has(id)).length
    }
    throw new Error('the double knows no such script')
  }
}
