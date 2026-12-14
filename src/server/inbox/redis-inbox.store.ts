/**
 * @fileoverview Redis-backed inbox store: three keys per user, every operation one Lua script.
 * @layer infrastructure
 */

import { Injectable } from '@nestjs/common'

import type {
  IInboxStore,
  InboxItem,
  InboxStoreListParams
} from '../interfaces/inbox-store.interface'
import { hashTenantRecipient } from '../utils/hash'
import { assertIdentifies } from '../utils/tenant-scope'
import { assertItemId } from './inbox-cursor'

// Read from the global once, when the module loads.
const stringify = JSON.stringify
const parse = JSON.parse

/** The slim Redis surface {@link RedisInboxStore} relies on (ioredis fits it). */
export interface RedisInboxLike {
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>
}

/** Construction options for {@link RedisInboxStore}. */
export interface RedisInboxStoreOptions {
  /** ioredis (or structurally compatible) client supplied by the consumer. */
  redisClient: RedisInboxLike
  /** Key namespace prefix. Default: `'notification'`. */
  namespace?: string
}

// KEYS: 1 ids (sorted set scored by creation time, so its order is the id order), 2 item bodies,
// 3 read instants. An item body never passes through `cjson`.

// ARGV: id, createdAt, body, readAt or '', maxItems, ttl in milliseconds, oldest createdAt kept.
const APPEND_LUA = `
  local function drop(ids)
    for _, id in ipairs(ids) do
      redis.call('ZREM', KEYS[1], id)
      redis.call('HDEL', KEYS[2], id)
      redis.call('HDEL', KEYS[3], id)
    end
  end
  redis.call('ZADD', KEYS[1], ARGV[2], ARGV[1])
  redis.call('HSET', KEYS[2], ARGV[1], ARGV[3])
  if ARGV[4] ~= '' then
    redis.call('HSET', KEYS[3], ARGV[1], ARGV[4])
  else
    redis.call('HDEL', KEYS[3], ARGV[1])
  end
  drop(redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', '(' .. ARGV[7]))
  local excess = redis.call('ZCARD', KEYS[1]) - tonumber(ARGV[5])
  if excess > 0 then drop(redis.call('ZRANGE', KEYS[1], 0, excess - 1)) end
  for _, key in ipairs(KEYS) do redis.call('PEXPIRE', key, ARGV[6]) end
  return 1
`

// ARGV: limit, beforeId or '', '1' for unread only, notBefore. Lua compares strings with the
// server's collation, so ids are compared byte by byte.
const LIST_LUA = `
  local function below(left, right)
    for i = 1, math.min(#left, #right) do
      local a, b = string.byte(left, i), string.byte(right, i)
      if a ~= b then return a < b end
    end
    return #left < #right
  end
  local page = {}
  for _, id in ipairs(redis.call('ZREVRANGEBYSCORE', KEYS[1], '+inf', ARGV[4])) do
    if #page >= tonumber(ARGV[1]) * 2 then break end
    local read = redis.call('HGET', KEYS[3], id)
    if (ARGV[2] == '' or below(id, ARGV[2])) and (ARGV[3] ~= '1' or not read) then
      table.insert(page, redis.call('HGET', KEYS[2], id))
      table.insert(page, read or '')
    end
  end
  return page
`

// ARGV: notBefore.
const COUNT_LUA = `
  local unread = 0
  for _, id in ipairs(redis.call('ZRANGEBYSCORE', KEYS[1], ARGV[1], '+inf')) do
    if redis.call('HEXISTS', KEYS[3], id) == 0 then unread = unread + 1 end
  end
  return unread
`

// ARGV: at, notBefore, then the ids; no id means every item.
const MARK_LUA = `
  local ids = {}
  if #ARGV > 2 then
    for i = 3, #ARGV do
      local score = redis.call('ZSCORE', KEYS[1], ARGV[i])
      if score and tonumber(score) >= tonumber(ARGV[2]) then table.insert(ids, ARGV[i]) end
    end
  else
    ids = redis.call('ZRANGEBYSCORE', KEYS[1], ARGV[2], '+inf')
  end
  local changed = 0
  for _, id in ipairs(ids) do
    changed = changed + redis.call('HSETNX', KEYS[3], id, ARGV[1])
  end
  local ttl = redis.call('PTTL', KEYS[1])
  if changed > 0 and ttl > 0 then redis.call('PEXPIRE', KEYS[3], ttl) end
  return changed
`

/** The stored body. The parser's own message quotes the data, so it is replaced. */
function bodyOf(data: string): InboxItem {
  try {
    return parse(data) as InboxItem
  } catch {
    throw new SyntaxError('A stored inbox item is not valid JSON')
  }
}

/** The items of a `list` answer: body and read instant, in turn. */
function itemsOf(answer: unknown): InboxItem[] {
  const flat = answer as string[]
  return Array.from({ length: flat.length / 2 }, (_, index) => {
    const readAt = flat[index * 2 + 1]
    return { ...bodyOf(flat[index * 2] as string), readAt: readAt === '' ? null : Number(readAt) }
  })
}

/**
 * Inbox store over Redis. A pair's keys expire one retention after its last item. Run the instance
 * with `maxmemory-policy noeviction`, or an evicted key loses items or their read state. On a
 * cluster the three keys of a pair share one slot.
 */
@Injectable()
export class RedisInboxStore implements IInboxStore {
  readonly name = 'redis'
  /** An ECMAScript private field: a client carries its password, and must not be serialized. */
  readonly #redis: RedisInboxLike
  private readonly namespace: string

  /**
   * @param options - The Redis client and optional namespace.
   */
  constructor(options: RedisInboxStoreOptions) {
    this.#redis = options.redisClient
    this.namespace = options.namespace ?? 'notification'
  }

  /**
   * Atomic append, trim and expiry (single `EVAL`).
   *
   * @param item - The item to store.
   * @param maxItems - How many of the newest items the pair keeps.
   * @param retentionSeconds - Older items are removed, and the keys expire after it.
   */
  async append(item: InboxItem, maxItems: number, retentionSeconds: number): Promise<void> {
    assertItemId(item.id)
    const { readAt, ...body } = item
    const ttl = retentionSeconds * 1000
    await this.run(
      APPEND_LUA,
      item.tenantId,
      item.userId,
      item.id,
      item.createdAt,
      stringify(body),
      readAt === null ? '' : readAt,
      maxItems,
      ttl,
      item.createdAt - ttl
    )
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the inbox belongs to.
   * @param params - The page asked for.
   * @returns The items, newest first.
   * @throws SyntaxError When a stored item is not the JSON this store wrote.
   */
  async list(tenantId: string, userId: string, params: InboxStoreListParams): Promise<InboxItem[]> {
    const { limit, beforeId, isUnreadOnly, notBefore } = params
    const answer = await this.run(
      LIST_LUA,
      tenantId,
      userId,
      limit,
      beforeId ?? '',
      isUnreadOnly ? '1' : '0',
      notBefore
    )
    return itemsOf(answer)
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the inbox belongs to.
   * @param notBefore - Older items do not count.
   * @returns How many items are unread.
   */
  async countUnread(tenantId: string, userId: string, notBefore: number): Promise<number> {
    return Number(await this.run(COUNT_LUA, tenantId, userId, notBefore))
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the inbox belongs to.
   * @param ids - The items to mark; an unknown id changes nothing.
   * @param at - When they were read.
   * @param notBefore - Older items are not marked.
   * @returns How many items changed.
   */
  async markRead(
    tenantId: string,
    userId: string,
    ids: readonly string[],
    at: number,
    notBefore: number
  ): Promise<number> {
    if (ids.length === 0) {
      return 0
    }
    return Number(await this.run(MARK_LUA, tenantId, userId, at, notBefore, ...ids))
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the inbox belongs to.
   * @param at - When they were read.
   * @param notBefore - Older items are not marked.
   * @returns How many items changed.
   */
  async markAllRead(
    tenantId: string,
    userId: string,
    at: number,
    notBefore: number
  ): Promise<number> {
    return Number(await this.run(MARK_LUA, tenantId, userId, at, notBefore))
  }

  /** `{namespace}:inbox:{<digest>}:ids|items|read`; the braces are the cluster hash tag. */
  private run(
    script: string,
    tenantId: string,
    userId: string,
    ...args: Array<string | number>
  ): Promise<unknown> {
    assertIdentifies('RedisInboxStore', 'userId', userId)
    const base = `${this.namespace}:inbox:{${hashTenantRecipient(tenantId, userId)}}`
    return this.#redis.eval(script, 3, `${base}:ids`, `${base}:items`, `${base}:read`, ...args)
  }
}
