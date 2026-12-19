/**
 * @fileoverview Behaviour every `IPushDeviceStore` must show, as named cases a test runner can run.
 * @layer testing
 */

import { randomUUID } from 'node:crypto'
import { inspect } from 'node:util'

import type { IPushDeviceStore, PushDevice } from '../server/interfaces/push-device-store.interface'

/** One rule of the store contract. */
export interface PushDeviceStoreContractCase {
  name: string
  run: () => Promise<void>
}

/** Builds the store under test; called once per case. */
export type PushDeviceStoreFactory = () => IPushDeviceStore

/** How many registrations race for one user. */
const RACERS = 25

/** How many tokens two users race for, each registering all of them: under the bound of 10. */
const RACED_TOKENS = 8

/** Fresh identifiers, so cases do not see each other on a shared backend. */
interface Scope {
  tenantId: string
  otherTenantId: string
  userId: string
  otherUserId: string
  now: number
}

function check(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`IPushDeviceStore contract violated: ${message}`)
  }
}

function newScope(): Scope {
  return {
    tenantId: `tenant-${randomUUID()}`,
    otherTenantId: `tenant-${randomUUID()}`,
    userId: `user-${randomUUID()}`,
    otherUserId: `user-${randomUUID()}`,
    now: Date.now()
  }
}

/** A device of the scope's user, seen `age` milliseconds after the scope began. */
function device(
  scope: Scope,
  token: string,
  age = 0,
  change: Partial<PushDevice> = {}
): PushDevice {
  return {
    tenantId: scope.tenantId,
    userId: scope.userId,
    token,
    platform: 'ios',
    registeredAt: scope.now + age,
    lastSeenAt: scope.now + age,
    ...change
  }
}

async function tokensOf(
  store: IPushDeviceStore,
  tenantId: string,
  userId: string
): Promise<string> {
  const held = await store.listByUser(tenantId, userId)
  return held
    .map((entry) => entry.token)
    .sort()
    .join()
}

/** What a store did with a device it may refuse: whether it did, and all the text of its answer. */
async function refusal(
  store: IPushDeviceStore,
  device: PushDevice
): Promise<{ refused: boolean; said: string }> {
  try {
    await store.upsert(device, 10)
    return { refused: false, said: '' }
  } catch (error) {
    return {
      refused: true,
      said: `${String(error)} ${inspect(error, { depth: null, showHidden: true })}`
    }
  }
}

type Case = readonly [string, (store: IPushDeviceStore, scope: Scope) => Promise<void>]

const CASES: readonly Case[] = [
  [
    'answers a device as it was stored, with and without a label',
    async (store, scope): Promise<void> => {
      const first = await store.upsert(device(scope, 'a', 0, { label: 'Phone' }), 10)
      await store.upsert(device(scope, 'b', 1, { platform: 'web' }), 10)
      const held = await store.listByUser(scope.tenantId, scope.userId)
      const a = held.find((entry) => entry.token === 'a')
      const b = held.find((entry) => entry.token === 'b')
      check(first.isNew, 'a token not held before must be new')
      check(held.length === 2, 'both devices must be listed')
      check(a?.label === 'Phone' && a.platform === 'ios', 'label and platform must be kept')
      check(a?.tenantId === scope.tenantId && a.userId === scope.userId, 'ids must be kept')
      check(a?.registeredAt === scope.now && a.lastSeenAt === scope.now, 'instants must be kept')
      check(b !== undefined && b.label === undefined, 'an absent label must stay absent')
      check(b?.platform === 'web', 'each device keeps its own platform')
    }
  ],
  [
    'refreshes a token its user already holds and keeps when it was registered',
    async (store, scope): Promise<void> => {
      await store.upsert(device(scope, 'a', 0, { label: 'Phone' }), 10)
      const again = await store.upsert(device(scope, 'a', 5, { platform: 'android' }), 10)
      const held = await store.listByUser(scope.tenantId, scope.userId)
      check(!again.isNew, 'a token the user holds must not be new')
      check(held.length === 1, 'one token is one device')
      check(held[0]?.registeredAt === scope.now, 'registeredAt must be kept')
      check(held[0]?.lastSeenAt === scope.now + 5, 'lastSeenAt must move')
      check(held[0]?.platform === 'android', 'the platform must be refreshed')
      check(held[0]?.label === undefined, 'a label that is no longer given must go')
    }
  ],
  [
    'moves a token to the user who registers it, as a new registration',
    async (store, scope): Promise<void> => {
      await store.upsert(device(scope, 'a'), 10)
      const moved = await store.upsert(device(scope, 'a', 5, { userId: scope.otherUserId }), 10)
      const held = await store.listByUser(scope.tenantId, scope.otherUserId)
      check(moved.isNew, 'a token taken from another user must be new')
      check((await tokensOf(store, scope.tenantId, scope.userId)) === '', 'the old user loses it')
      check((await store.countByUser(scope.tenantId, scope.userId)) === 0, 'and its count')
      check(held[0]?.registeredAt === scope.now + 5, 'registeredAt must start again')
      check((await store.countByTenant(scope.tenantId)) === 1, 'a token is stored once')
    }
  ],
  [
    'keeps one token of two tenants apart',
    async (store, scope): Promise<void> => {
      await store.upsert(device(scope, 'a'), 10)
      await store.upsert(device(scope, 'a', 1, { tenantId: scope.otherTenantId }), 10)
      check((await store.countByTenant(scope.tenantId)) === 1, 'the first tenant keeps it')
      check((await store.countByTenant(scope.otherTenantId)) === 1, 'the second holds its own')
      check(await store.remove(scope.tenantId, scope.userId, 'a'), 'it can be removed')
      check((await store.countByTenant(scope.otherTenantId)) === 1, 'only in its tenant')
    }
  ],
  [
    'removes the oldest seen device of a user past the bound',
    async (store, scope): Promise<void> => {
      await store.upsert(device(scope, 'a', 2), 3)
      await store.upsert(device(scope, 'b', 1), 3)
      await store.upsert(device(scope, 'c', 3), 3)
      await store.upsert(device(scope, 'other', 0, { userId: scope.otherUserId }), 3)
      await store.upsert(device(scope, 'a', 4), 3)
      const refreshed = await tokensOf(store, scope.tenantId, scope.userId)
      check(refreshed === 'a,b,c', 'a refresh at the bound evicts nothing')
      await store.upsert(device(scope, 'd', 5), 3)
      check((await tokensOf(store, scope.tenantId, scope.userId)) === 'a,c,d', 'b was oldest')
      check((await store.countByTenant(scope.tenantId)) === 4, 'an evicted device is gone')
      await store.upsert(device(scope, 'e', 6), 1)
      check((await tokensOf(store, scope.tenantId, scope.userId)) === 'e', 'a lower bound holds')
      check((await tokensOf(store, scope.tenantId, scope.otherUserId)) === 'other', 'only its user')
    }
  ],
  [
    'keeps the device it was given even when it is the oldest',
    async (store, scope): Promise<void> => {
      await store.upsert(device(scope, 'a', 5), 2)
      await store.upsert(device(scope, 'b', 6), 2)
      const full = await tokensOf(store, scope.tenantId, scope.userId)
      check(full === 'a,b', 'a user holds up to the bound')
      await store.upsert(device(scope, 'c', 0), 2)
      check((await tokensOf(store, scope.tenantId, scope.userId)) === 'b,c', 'a was evicted')
    }
  ],
  [
    'holds the bound when registrations race',
    async (store, scope): Promise<void> => {
      await Promise.all(
        Array.from({ length: RACERS }, (_, index) =>
          store.upsert(device(scope, `t${String(index)}`, index), 3)
        )
      )
      check((await store.countByUser(scope.tenantId, scope.userId)) === 3, 'never past the bound')
      check((await store.countByTenant(scope.tenantId)) === 3, 'nothing is left behind')
    }
  ],
  [
    'holds the bound of the user a token moves to',
    async (store, scope): Promise<void> => {
      const taker = { userId: scope.otherUserId }
      await store.upsert(device(scope, 'a'), 1)
      await store.upsert(device(scope, 'b', 1, taker), 1)
      await store.upsert(device(scope, 'a', 2, taker), 1)
      check((await tokensOf(store, scope.tenantId, scope.otherUserId)) === 'a', 'b was evicted')
      check((await store.countByTenant(scope.tenantId)) === 1, 'one token is left')
    }
  ],
  [
    'removes a token only for the user who holds it',
    async (store, scope): Promise<void> => {
      await store.upsert(device(scope, 'b', 0, { userId: scope.otherUserId }), 10)
      await store.upsert(device(scope, 'a'), 10)
      await store.upsert(device(scope, 'c', 1), 10)
      const stranger = newScope().userId
      check(!(await store.remove(scope.tenantId, scope.otherUserId, 'a')), 'not of another user')
      check(!(await store.remove(scope.otherTenantId, scope.userId, 'a')), 'not of another tenant')
      check(!(await store.remove(scope.tenantId, stranger, 'a')), 'not for a user holding none')
      check((await store.countByUser(scope.tenantId, scope.userId)) === 2, 'it is still there')
      check(await store.remove(scope.tenantId, scope.userId, 'a'), 'its user removes it')
      check(!(await store.remove(scope.tenantId, scope.userId, 'a')), 'once')
      const mine = await tokensOf(store, scope.tenantId, scope.userId)
      const theirs = await tokensOf(store, scope.tenantId, scope.otherUserId)
      check(mine === 'c', 'its user keeps the rest')
      check(theirs === 'b', 'another user keeps theirs')
      check((await store.countByTenant(scope.tenantId)) === 2, 'and it is gone')
    }
  ],
  [
    'removes many tokens of one tenant whoever holds them',
    async (store, scope): Promise<void> => {
      await store.upsert(device(scope, 'a'), 10)
      await store.upsert(device(scope, 'b', 1, { userId: scope.otherUserId }), 10)
      await store.upsert(device(scope, 'c', 2), 10)
      await store.upsert(device(scope, 'a', 3, { tenantId: scope.otherTenantId }), 10)
      // The two ids are tokens nobody registered.
      const asked = ['a', 'b', 'a', scope.userId, scope.otherUserId]
      const removed = await store.removeMany(scope.tenantId, asked)
      check(removed === 2, 'it must count the tokens that were there')
      check((await tokensOf(store, scope.tenantId, scope.userId)) === 'c', 'the rest stays')
      check((await store.countByUser(scope.tenantId, scope.otherUserId)) === 0, 'for any user')
      check((await store.countByTenant(scope.otherTenantId)) === 1, 'in one tenant only')
      check((await store.removeMany(scope.tenantId, [])) === 0, 'none is none')
    }
  ],
  [
    'counts the devices of a user, of a tenant and of all tenants',
    async (store, scope): Promise<void> => {
      await store.upsert(device(scope, 'a'), 10)
      await store.upsert(device(scope, 'b', 1, { userId: scope.otherUserId }), 10)
      await store.upsert(device(scope, 'c', 2, { tenantId: scope.otherTenantId }), 10)
      const mine = await tokensOf(store, scope.tenantId, scope.userId)
      const theirs = await tokensOf(store, scope.tenantId, scope.otherUserId)
      const ofUser = await store.countByUser(scope.tenantId, scope.userId)
      check(mine === 'a' && ofUser === 1, 'of the user')
      check(theirs === 'b' && (await store.countByTenant(scope.tenantId)) === 2, 'of the tenant')
      check((await store.countAll()) >= 3, 'of every tenant')
      check((await store.countByTenant(newScope().tenantId)) === 0, 'an unknown tenant has none')
    }
  ],
  [
    'refuses a write it could not read back, and writes nothing',
    async (store, scope): Promise<void> => {
      const refuses = async (change: Partial<PushDevice>, maxDevices = 10): Promise<boolean> => {
        try {
          await store.upsert(device(scope, 'a'.repeat(16), 0, change), maxDevices)
          return false
        } catch {
          return true
        }
      }
      check(await refuses({ token: 'a'.repeat(257) }), 'a token over 256 characters')
      check(await refuses({ registeredAt: Number.NaN }), 'a registeredAt that is not finite')
      check(await refuses({ lastSeenAt: Number.POSITIVE_INFINITY }), 'a lastSeenAt not finite')
      check(await refuses({ label: 'x'.repeat(65) }), 'a label over 64 characters')
      check(await refuses({}, 0), 'a bound of 0')
      check((await store.countByUser(scope.tenantId, scope.userId)) === 0, 'it wrote something')
      check(!(await refuses({})), 'a valid write was refused')
      await store.upsert(device(scope, 'a'.repeat(256), 1, { label: 'x'.repeat(64) }), 10)
      check((await store.countByUser(scope.tenantId, scope.userId)) === 2, 'the longest token')
    }
  ],
  [
    'takes at most 500 tokens in one removeMany',
    async (store, scope): Promise<void> => {
      const tokens = (count: number): string[] =>
        Array.from({ length: count }, (_, i) => `t${String(i)}`)
      await store.upsert(device(scope, 'seed'), 10)
      await store.removeMany(scope.tenantId, tokens(500))
      let refused = false
      try {
        await store.removeMany(scope.tenantId, tokens(501))
      } catch {
        refused = true
      }
      check(refused, '501 tokens were accepted')
    }
  ],
  [
    'keeps apart ids that share a separator',
    async (store, scope): Promise<void> => {
      const left = { tenantId: `${scope.tenantId}:a`, userId: 'b' }
      const right = { tenantId: scope.tenantId, userId: 'a:b' }
      await store.upsert(device(scope, 'x', 0, left), 10)
      await store.upsert(device(scope, 'y', 1, right), 10)
      check((await tokensOf(store, left.tenantId, left.userId)) === 'x', 'the first pair')
      check((await tokensOf(store, right.tenantId, right.userId)) === 'y', 'the second pair')
    }
  ],
  [
    'leaves one owner of a token two users register at once',
    async (store, scope): Promise<void> => {
      const tokens = Array.from({ length: RACED_TOKENS }, (_, index) => `r${String(index)}`)
      const taker = { userId: scope.otherUserId }
      await Promise.all(
        tokens.flatMap((token, index) => [
          store.upsert(device(scope, token, index), 10),
          store.upsert(device(scope, token, index, taker), 10)
        ])
      )
      const mine = (await store.listByUser(scope.tenantId, scope.userId)).map((d) => d.token)
      const theirs = (await store.listByUser(scope.tenantId, scope.otherUserId)).map((d) => d.token)
      for (const token of tokens) {
        const owners = Number(mine.includes(token)) + Number(theirs.includes(token))
        check(owners === 1, 'a token two users register at once must have one owner')
      }
      check(mine.length + theirs.length === tokens.length, 'a token is listed once')
      check((await store.countByTenant(scope.tenantId)) === tokens.length, 'a token is stored once')
      check((await store.countByUser(scope.tenantId, scope.userId)) === mine.length, 'its count')
    }
  ],
  [
    'refuses a token that is not well-formed text, writes nothing and does not name it',
    async (store, scope): Promise<void> => {
      const stem = `tok-${randomUUID()}`
      const lone = (code: number): string => String.fromCodePoint(code)
      const illFormed = [
        `${stem}${lone(0xd800)}`,
        `${lone(0xdc00)}${stem}`,
        `${stem}${lone(0)}`,
        `${stem}${lone(7)}`,
        `${stem}${lone(0x1f)}`,
        `${stem}${lone(0x7f)}`,
        `${stem}${lone(0x85)}`
      ]
      for (const token of illFormed) {
        const answer = await refusal(store, device(scope, token))
        check(answer.refused, 'an ill-formed or control-character token was accepted')
        check(!answer.said.includes(stem), 'a refusal must not carry the token')
      }
      check((await store.countByUser(scope.tenantId, scope.userId)) === 0, 'it wrote something')
      check((await store.countByTenant(scope.tenantId)) === 0, 'it left something behind')
      const pair = `${stem}${String.fromCodePoint(0x1f600)}`
      const kept = await refusal(store, device(scope, pair))
      check(!kept.refused, 'a well-formed token holding a surrogate pair was refused')
      check((await tokensOf(store, scope.tenantId, scope.userId)) === pair, 'the pair is kept')
    }
  ]
]

/**
 * @param createStore - Builds the store under test.
 * @returns The cases; run each as one test, for example
 * `for (const { name, run } of pushDeviceStoreContract(make)) it(name, run)`.
 */
export function pushDeviceStoreContract(
  createStore: PushDeviceStoreFactory
): PushDeviceStoreContractCase[] {
  return CASES.map(([name, run]) => ({ name, run: () => run(createStore(), newScope()) }))
}
