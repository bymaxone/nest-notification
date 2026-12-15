/**
 * @fileoverview Redis-backed device store: one cluster slot per tenant, every change one Lua script.
 * @layer infrastructure
 */

import { Injectable } from '@nestjs/common'

import type {
  IPushDeviceStore,
  PushDevice,
  PushDeviceUpsert
} from '../interfaces/push-device-store.interface'
import { sha256Hex } from '../utils/captured-crypto'
import { assertIdentifies, isWellFormed } from '../utils/tenant-scope'
import { assertDeviceWrite, assertRemoveBatch } from './push-device-write'

// Read from the global once, when the module loads.
const stringify = JSON.stringify
const parse = JSON.parse

const OWNER = 'RedisPushDeviceStore'

/** How often a change is tried again after the token's owner changed under it. */
const MAX_OWNER_CHANGES = 32

/** The slim Redis surface {@link RedisPushDeviceStore} relies on (ioredis fits it). */
export interface RedisPushDeviceLike {
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>
}

/** Construction options for {@link RedisPushDeviceStore}. */
export interface RedisPushDeviceStoreOptions {
  /** ioredis (or structurally compatible) client supplied by the consumer. */
  redisClient: RedisPushDeviceLike
  /** Key namespace prefix. Default: `'notification'`. */
  namespace?: string
}

// KEYS of a tenant: 1 owners (user by token), 2 bodies, 3 registration instants, 4 the tokens of
// one user, scored by the last instant seen. A script declares every key it touches, so the set of
// the user a token moves from is KEYS[5]: the caller names the owner it expects, and a script that
// finds another one changes nothing and answers it.

// ARGV: token, user, expected previous owner, body, lastSeenAt, registeredAt, maxDevices.
const UPSERT_LUA = `
  local owner = redis.call('HGET', KEYS[1], ARGV[1])
  if owner and owner ~= ARGV[2] and owner ~= ARGV[3] then return { -1, owner } end
  local isNew = 0
  if owner ~= ARGV[2] then
    isNew = 1
    if owner then redis.call('ZREM', KEYS[5], ARGV[1]) end
  end
  local excess = redis.call('ZCARD', KEYS[4]) - tonumber(ARGV[7]) + 1
  if redis.call('ZSCORE', KEYS[4], ARGV[1]) then excess = excess - 1 end
  for _, token in ipairs(redis.call('ZRANGE', KEYS[4], 0, -1)) do
    if excess <= 0 then break end
    if token ~= ARGV[1] then
      redis.call('ZREM', KEYS[4], token)
      redis.call('HDEL', KEYS[1], token)
      redis.call('HDEL', KEYS[2], token)
      redis.call('HDEL', KEYS[3], token)
      excess = excess - 1
    end
  end
  redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
  redis.call('HSET', KEYS[2], ARGV[1], ARGV[4])
  if isNew == 1 then redis.call('HSET', KEYS[3], ARGV[1], ARGV[6]) end
  redis.call('ZADD', KEYS[4], ARGV[5], ARGV[1])
  return { isNew, redis.call('HLEN', KEYS[1]) }
`

// ARGV: token, expected owner. KEYS[4] is the set of that owner.
const DROP_LUA = `
  local owner = redis.call('HGET', KEYS[1], ARGV[1])
  if not owner then return { 0, redis.call('HLEN', KEYS[1]) } end
  if owner ~= ARGV[2] then return { -1, owner } end
  redis.call('ZREM', KEYS[4], ARGV[1])
  redis.call('HDEL', KEYS[1], ARGV[1])
  redis.call('HDEL', KEYS[2], ARGV[1])
  redis.call('HDEL', KEYS[3], ARGV[1])
  return { 1, redis.call('HLEN', KEYS[1]) }
`

// KEYS: 1 the tokens of one user, 2 bodies, 3 registration instants.
const LIST_LUA = `
  local found = {}
  for _, token in ipairs(redis.call('ZREVRANGE', KEYS[1], 0, -1)) do
    table.insert(found, token)
    table.insert(found, redis.call('HGET', KEYS[2], token))
    table.insert(found, redis.call('HGET', KEYS[3], token))
  end
  return found
`

const COUNT_USER_LUA = `return redis.call('ZCARD', KEYS[1])`

const COUNT_TENANT_LUA = `return redis.call('HLEN', KEYS[1])`

// ARGV: tenant digest, its count.
const PLATFORM_SET_LUA = `
  if tonumber(ARGV[2]) == 0 then return redis.call('HDEL', KEYS[1], ARGV[1]) end
  return redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
`

const PLATFORM_COUNT_LUA = `
  local total = 0
  for _, count in ipairs(redis.call('HVALS', KEYS[1])) do total = total + tonumber(count) end
  return total
`

type Body = Pick<PushDevice, 'platform' | 'label' | 'lastSeenAt'>

/** The stored body. The parser's own message quotes the data, so it is replaced. */
function bodyOf(data: string): Body {
  try {
    return parse(data) as Body
  } catch {
    throw new SyntaxError('A stored push device is not valid JSON')
  }
}

/**
 * Device store over Redis. Nothing expires. Run the instance with `maxmemory-policy noeviction`,
 * or an evicted key loses devices. On a cluster the keys of a tenant share one slot, and the
 * platform total lives apart: it is written after each change, so `countAll` is approximate until
 * the next change of a tenant whose write was lost.
 */
@Injectable()
export class RedisPushDeviceStore implements IPushDeviceStore {
  readonly name = 'redis'
  /** An ECMAScript private field: a client carries its password, and must not be serialized. */
  readonly #redis: RedisPushDeviceLike
  private readonly namespace: string

  /**
   * @param options - The Redis client and optional namespace.
   */
  constructor(options: RedisPushDeviceStoreOptions) {
    this.#redis = options.redisClient
    this.namespace = options.namespace ?? 'notification'
  }

  /**
   * @param device - The device to store.
   * @param maxDevices - How many devices the user is left with at most.
   * @returns Whether the user did not hold the token before.
   * @throws NotificationException (`INVALID_SCOPE_IDENTIFIER`) When the tenant, user or token
   *   identifies nothing.
   */
  async upsert(device: PushDevice, maxDevices: number): Promise<PushDeviceUpsert> {
    const { tenantId, userId, token, platform, label, lastSeenAt, registeredAt } = device
    assertDeviceWrite(OWNER, device, maxDevices)
    const base = this.base(tenantId)
    const body = stringify({ platform, label, lastSeenAt })
    const answer = await this.asOwner(userId, (expected) =>
      this.#redis.eval(
        UPSERT_LUA,
        5,
        `${base}:owners`,
        `${base}:bodies`,
        `${base}:registered`,
        this.userKey(base, userId),
        this.userKey(base, expected),
        token,
        userId,
        expected,
        body,
        lastSeenAt,
        registeredAt,
        maxDevices
      )
    )
    await this.count(tenantId, answer[1])
    return { isNew: answer[0] === 1 }
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user who must hold the token.
   * @param token - The token to remove.
   * @returns Whether it was removed.
   */
  async remove(tenantId: string, userId: string, token: string): Promise<boolean> {
    assertIdentifies(OWNER, 'userId', userId)
    const base = this.base(tenantId)
    // Redis would read it as the token with U+FFFD in place of the surrogate.
    if (!isWellFormed(token)) {
      return false
    }
    const answer = (await this.drop(base, token, userId)) as [unknown, number]
    if (Number(answer[0]) !== 1) {
      return false
    }
    await this.count(tenantId, answer[1])
    return true
  }

  /**
   * One atomic step per token.
   *
   * @param tenantId - Tenant isolation scope.
   * @param tokens - The tokens to remove, whoever holds them.
   * @returns How many there were.
   */
  async removeMany(tenantId: string, tokens: readonly string[]): Promise<number> {
    assertRemoveBatch(OWNER, tokens)
    const base = this.base(tenantId)
    let removed = 0
    for (const token of tokens.filter(isWellFormed)) {
      // A user id is never blank, so no token is held by the first expected owner.
      const answer = await this.asOwner('', (expected) => this.drop(base, token, expected))
      removed += answer[0]
      await this.count(tenantId, answer[1])
    }
    return removed
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the devices belong to.
   * @returns The devices, the most recently seen first.
   * @throws SyntaxError When a stored device is not the JSON this store wrote.
   */
  async listByUser(tenantId: string, userId: string): Promise<PushDevice[]> {
    assertIdentifies(OWNER, 'userId', userId)
    const base = this.base(tenantId)
    const flat = (await this.#redis.eval(
      LIST_LUA,
      3,
      this.userKey(base, userId),
      `${base}:bodies`,
      `${base}:registered`
    )) as string[]
    return Array.from({ length: flat.length / 3 }, (_, index) => {
      const body = bodyOf(flat[index * 3 + 1] as string)
      return {
        tenantId,
        userId,
        token: flat[index * 3] as string,
        ...body,
        registeredAt: Number(flat[index * 3 + 2])
      }
    })
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the devices belong to.
   * @returns How many devices the user holds.
   */
  async countByUser(tenantId: string, userId: string): Promise<number> {
    assertIdentifies(OWNER, 'userId', userId)
    const key = this.userKey(this.base(tenantId), userId)
    return Number(await this.#redis.eval(COUNT_USER_LUA, 1, key))
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @returns How many devices the tenant holds.
   */
  async countByTenant(tenantId: string): Promise<number> {
    const key = `${this.base(tenantId)}:owners`
    return Number(await this.#redis.eval(COUNT_TENANT_LUA, 1, key))
  }

  /**
   * @returns The sum of the tenants' counts as last written.
   */
  async countAll(): Promise<number> {
    return Number(await this.#redis.eval(PLATFORM_COUNT_LUA, 1, this.platformKey()))
  }

  private drop(base: string, token: string, expected: string): Promise<unknown> {
    return this.#redis.eval(
      DROP_LUA,
      4,
      `${base}:owners`,
      `${base}:bodies`,
      `${base}:registered`,
      this.userKey(base, expected),
      token,
      expected
    )
  }

  /**
   * Runs a change that names the owner it expects, again with the owner it answers, until it
   * takes. The answer is what changed and the tenant's count.
   */
  private async asOwner(
    first: string,
    change: (expected: string) => Promise<unknown>
  ): Promise<[number, number]> {
    let expected = first
    for (let tried = 0; tried < MAX_OWNER_CHANGES; tried += 1) {
      // A client may answer integers as strings (ioredis `stringNumbers`).
      const [outcome, rest] = (await change(expected)) as [unknown, unknown]
      if (Number(outcome) !== -1) {
        return [Number(outcome), Number(rest)]
      }
      expected = rest as string
    }
    throw new Error('A push token kept changing owner')
  }

  /**
   * Writes the tenant's count into the platform total. The device write is stored by now, so a
   * failure here is not the caller's: the next change of the tenant writes the count again.
   */
  private async count(tenantId: string, count: number): Promise<void> {
    try {
      await this.#redis.eval(PLATFORM_SET_LUA, 1, this.platformKey(), sha256Hex(tenantId), count)
    } catch {
      // See above: `countAll` is documented as approximate.
    }
  }

  /** `{namespace}:push:{<tenant digest>}`; the braces are the cluster hash tag. */
  private base(tenantId: string): string {
    assertIdentifies(OWNER, 'tenantId', tenantId)
    return `${this.namespace}:push:{${sha256Hex(tenantId)}}`
  }

  private userKey(base: string, userId: string): string {
    return `${base}:user:${sha256Hex(userId)}`
  }

  private platformKey(): string {
    return `${this.namespace}:push-devices`
  }
}
