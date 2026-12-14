/**
 * @fileoverview Executable contract for third-party `IInboxStore` implementations.
 * @layer testing
 *
 * A type cannot check that a trim is atomic, that expired items stay hidden or that two tenants
 * never meet. The cases below are plain async functions that throw on violation, so they run under
 * any test runner:
 *
 * ```ts
 * for (const { name, run } of inboxStoreContract(() => new MyStore(client))) {
 *   it(name, run)
 * }
 * ```
 */

import { randomUUID } from 'node:crypto'

import type {
  IInboxStore,
  InboxItem,
  InboxStoreListParams
} from '../server/interfaces/inbox-store.interface'

/** One executable obligation. `run` throws when the store violates it. */
export interface InboxStoreContractCase {
  /** What the case checks, suitable as a test title. */
  name: string
  /** Runs the case against a fresh store; throws on violation. */
  run: () => Promise<void>
}

/** Builds the store under test; it is called once per case. */
export type InboxStoreFactory = () => IInboxStore | Promise<IInboxStore>

// Read from the global once, when the module loads.
const stringify = JSON.stringify

/** Concurrency of the atomicity cases: enough to lose a race that exists. */
const RACERS = 25

const DAY_SECONDS = 86_400

/** The keys one case owns, so runs against one backend do not see each other. */
interface Scope {
  tenantId: string
  otherTenantId: string
  userId: string
  otherUserId: string
  /** The instant the case builds its items around. */
  now: number
}

type Body = (store: IInboxStore, scope: Scope) => Promise<void>

function check(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`IInboxStore contract violated: ${message}`)
  }
}

/** The `n`th item of a pair: a greater `n` is a newer item with a greater id. */
function item(scope: Scope, n: number, over: Partial<InboxItem> = {}): InboxItem {
  return {
    id: `item-${String(n).padStart(4, '0')}`,
    tenantId: scope.tenantId,
    userId: scope.userId,
    type: 'contract.event',
    title: `Title ${String(n)}`,
    createdAt: scope.now + n,
    readAt: null,
    ...over
  }
}

/** Appends the items `from` to `to`, one after the other. */
async function fill(store: IInboxStore, scope: Scope, from: number, to: number): Promise<void> {
  for (let n = from; n <= to; n += 1) {
    await store.append(item(scope, n), 100, DAY_SECONDS)
  }
}

/** The pair's items, newest first, by default every one of them. */
function page(
  store: IInboxStore,
  scope: Scope,
  over: Partial<InboxStoreListParams> = {}
): Promise<InboxItem[]> {
  const params = { limit: 100, isUnreadOnly: false, notBefore: scope.now, ...over }
  return store.list(scope.tenantId, scope.userId, params)
}

/** The titles' numbers, which is how the cases name items. */
function numbers(items: readonly InboxItem[]): string {
  return stringify(items.map((entry) => Number(entry.id.slice(-4))))
}

/** Every field a store must give back as it got it, but the target. */
const FIELDS: ReadonlyArray<readonly [string, (held: InboxItem) => unknown]> = [
  ['id', (held): unknown => held.id],
  ['tenantId', (held): unknown => held.tenantId],
  ['userId', (held): unknown => held.userId],
  ['type', (held): unknown => held.type],
  ['title', (held): unknown => held.title],
  ['body', (held): unknown => held.body],
  ['createdAt', (held): unknown => held.createdAt],
  ['readAt', (held): unknown => held.readAt]
]

async function roundTrip(store: IInboxStore, scope: Scope): Promise<void> {
  const full = item(scope, 1, { body: 'Body "1"\n', target: { kind: 'route', path: '/a/b' } })
  await store.append(full, 100, DAY_SECONDS)
  const [held] = await page(store, scope)
  check(held !== undefined, 'list did not answer the appended item')
  for (const [field, read] of FIELDS) {
    check(held !== undefined && read(held) === read(full), `list changed ${field}`)
  }
  check(held?.target?.kind === 'route' && held.target.path === '/a/b', 'list changed the target')
}

async function absentFields(store: IInboxStore, scope: Scope): Promise<void> {
  await store.append(item(scope, 1), 100, DAY_SECONDS)
  const [held] = await page(store, scope)
  check(held !== undefined && held.body === undefined, 'a body that was not given is not absent')
  check(
    held !== undefined && held.target === undefined,
    'a target that was not given is not absent'
  )
}

// The longest id the service reads; a store that cuts it short would answer an id nobody gave.
async function longestId(store: IInboxStore, scope: Scope): Promise<void> {
  const id = `${'i'.repeat(127)}1`
  await store.append(item(scope, 1, { id }), 100, DAY_SECONDS)
  const [held] = await page(store, scope)
  check(held?.id === id, 'an id of 128 characters was not kept whole')
}

// Outside printable ASCII, code unit order and byte order disagree, so no store may hold such an id.
async function refusedIds(store: IInboxStore, scope: Scope): Promise<void> {
  for (const id of ['', '\u00e9', '\u{10000}', 'a\n', 'i'.repeat(129)]) {
    let isRefused = false
    try {
      await store.append(item(scope, 1, { id }), 100, DAY_SECONDS)
    } catch {
      isRefused = true
    }
    check(isRefused, 'append took an id that is not 1 to 128 printable ASCII characters')
  }
  check((await page(store, scope)).length === 0, 'a refused append left an item')
}

async function orderAndPages(store: IInboxStore, scope: Scope): Promise<void> {
  for (const n of [2, 5, 1, 4, 3]) {
    await store.append(item(scope, n), 100, DAY_SECONDS)
  }
  check(numbers(await page(store, scope)) === '[5,4,3,2,1]', 'list is not newest first')
  check(numbers(await page(store, scope, { limit: 2 })) === '[5,4]', 'list ignored the limit')
  const next = await page(store, scope, { limit: 2, beforeId: item(scope, 4).id })
  check(numbers(next) === '[3,2]', 'beforeId did not start below the given id')
  const gone = await page(store, scope, { beforeId: 'item-0002x' })
  check(numbers(gone) === '[2,1]', 'beforeId of an item that does not exist was not honoured')
}

/** Items of one creation instant, which only their ids order. */
async function tiedPages(store: IInboxStore, scope: Scope): Promise<void> {
  for (const n of [2, 5, 1, 4, 3]) {
    await store.append(item(scope, n, { createdAt: scope.now }), 100, DAY_SECONDS)
  }
  const seen: InboxItem[] = []
  // One call past the five items, so that a repeated item shows.
  for (let walked = 0; walked <= 5; walked += 1) {
    const last = seen.at(-1)
    const after = last === undefined ? {} : { beforeId: last.id }
    seen.push(...(await page(store, scope, { limit: 1, ...after })))
  }
  check(
    numbers(seen) === '[5,4,3,2,1]',
    'pages of one creation instant skipped or repeated an item'
  )
}

async function trimming(store: IInboxStore, scope: Scope): Promise<void> {
  for (let n = 1; n <= 5; n += 1) {
    await store.append(item(scope, n), 3, DAY_SECONDS)
  }
  check(numbers(await page(store, scope)) === '[5,4,3]', 'append did not keep the newest maxItems')
  check(
    (await store.countUnread(scope.tenantId, scope.userId, scope.now)) === 3,
    'trimmed items still count as unread'
  )
}

async function concurrentTrimming(store: IInboxStore, scope: Scope): Promise<void> {
  await Promise.all(
    Array.from({ length: RACERS }, (_, index) =>
      store.append(item(scope, index + 1), 5, DAY_SECONDS)
    )
  )
  check(
    numbers(await page(store, scope)) === '[25,24,23,22,21]',
    'concurrent appends did not leave exactly the newest maxItems'
  )
}

async function retention(store: IInboxStore, scope: Scope): Promise<void> {
  await fill(store, scope, 1, 3)
  const notBefore = scope.now + 2
  check(
    numbers(await page(store, scope, { notBefore })) === '[3,2]',
    'list answered an expired item'
  )
  check(
    (await store.countUnread(scope.tenantId, scope.userId, notBefore)) === 2,
    'an expired item counts as unread'
  )
  const ids = [item(scope, 1).id]
  check(
    (await store.markRead(scope.tenantId, scope.userId, ids, scope.now, notBefore)) === 0,
    'markRead changed an expired item'
  )
  check(
    (await store.markAllRead(scope.tenantId, scope.userId, scope.now, notBefore)) === 2,
    'markAllRead counted an expired item'
  )
}

async function marking(store: IInboxStore, scope: Scope): Promise<void> {
  await fill(store, scope, 1, 3)
  const { tenantId, userId, now } = scope
  const ids = [item(scope, 2).id, item(scope, 2).id, 'item-9999']
  check(
    (await store.markRead(tenantId, userId, ids, now + 50, now)) === 1,
    'markRead did not answer how many items it changed'
  )
  check(
    (await store.markRead(tenantId, userId, ids, now + 60, now)) === 0,
    'markRead counted an item that was already read'
  )
  check(
    (await store.markRead(tenantId, userId, [], now + 60, now)) === 0,
    'markRead with no id changed something'
  )
  const read = (await page(store, scope)).find((entry) => entry.id === item(scope, 2).id)
  check(read?.readAt === now + 50, 'the item does not hold the first instant it was read at')
  check((await store.countUnread(tenantId, userId, now)) === 2, 'countUnread did not drop')
  const unread = await page(store, scope, { isUnreadOnly: true })
  check(numbers(unread) === '[3,1]', 'isUnreadOnly answered a read item')
  check(
    (await store.markAllRead(tenantId, userId, now + 70, now)) === 2,
    'markAllRead did not answer how many items it changed'
  )
  check((await store.countUnread(tenantId, userId, now)) === 0, 'markAllRead left unread items')
  check(
    stringify((await page(store, scope)).map((entry) => entry.readAt)) ===
      stringify([now + 70, now + 50, now + 70]),
    'markAllRead did not set its instant on the unread items alone'
  )
}

async function appendedAsRead(store: IInboxStore, scope: Scope): Promise<void> {
  await store.append(item(scope, 1, { readAt: scope.now }), 100, DAY_SECONDS)
  const [held] = await page(store, scope)
  check(held?.readAt === scope.now, 'readAt of an appended item was not kept')
  check(
    (await store.countUnread(scope.tenantId, scope.userId, scope.now)) === 0,
    'an item appended as read counts as unread'
  )
  await store.append(item(scope, 1), 100, DAY_SECONDS)
  check(
    (await store.countUnread(scope.tenantId, scope.userId, scope.now)) === 1,
    'an item appended again as unread kept its old read instant'
  )
}

async function isolation(store: IInboxStore, scope: Scope): Promise<void> {
  await fill(store, scope, 1, 2)
  const { tenantId, otherTenantId, userId, otherUserId, now } = scope
  const ids = [item(scope, 1).id, item(scope, 2).id]
  const params = { limit: 100, isUnreadOnly: false, notBefore: now }
  for (const [tenant, user] of [
    [otherTenantId, userId],
    [tenantId, otherUserId]
  ] as const) {
    check((await store.list(tenant, user, params)).length === 0, 'list crossed a tenant or a user')
    check(
      (await store.countUnread(tenant, user, now)) === 0,
      'countUnread crossed a tenant or a user'
    )
    check(
      (await store.markRead(tenant, user, ids, now, now)) === 0,
      'markRead changed the items of another tenant or user'
    )
    check(
      (await store.markAllRead(tenant, user, now, now)) === 0,
      'markAllRead changed the items of another tenant or user'
    )
  }
  check((await store.countUnread(tenantId, userId, now)) === 2, 'another pair changed this one')
  await sharedIds(store, scope)
}

// Run by `isolation`, on the two items it left. An id is unique inside a pair only, and a
// `beforeId` is only a position: taken from another pair, it pages the caller's items alone.
async function sharedIds(store: IInboxStore, scope: Scope): Promise<void> {
  const other = { ...scope, userId: scope.otherUserId }
  await store.append(item(other, 2, { title: 'Theirs' }), 100, DAY_SECONDS)
  await store.append(item(other, 3), 100, DAY_SECONDS)
  check(
    (await store.markRead(other.tenantId, other.userId, [item(other, 2).id], scope.now, 0)) === 1,
    'an id held by two pairs could not be marked in one'
  )
  check(
    numbers(await page(store, scope, { isUnreadOnly: true })) === '[2,1]',
    'marking an id read in one pair marked it in another'
  )
  const theirs = await page(store, other)
  check(
    numbers(theirs) === '[3,2]' && theirs[1]?.title === 'Theirs',
    'one id under two pairs did not stay two items'
  )
  const below = await page(store, scope, { beforeId: item(other, 3).id })
  check(numbers(below) === '[2,1]', 'beforeId of another pair did not page the caller alone')
}

// One id per pair is one item. Its read state is part of it: see `appendedAsRead`.
async function replacedId(store: IInboxStore, scope: Scope): Promise<void> {
  await fill(store, scope, 1, 2)
  await store.append(item(scope, 1, { title: 'Again' }), 100, DAY_SECONDS)
  const held = await page(store, scope)
  check(numbers(held) === '[2,1]', 'appending a held id left two items')
  check(held[1]?.title === 'Again', 'appending a held id did not replace the item')
}

const CASES: ReadonlyArray<readonly [string, Body]> = [
  ['answers an appended item with every field', roundTrip],
  ['leaves an optional field it was not given absent', absentFields],
  ['keeps an id of 128 characters whole', longestId],
  ['refuses an id that is not 1 to 128 printable ASCII characters', refusedIds],
  ['lists newest first, in pages below an id', orderAndPages],
  ['pages items of one creation instant in id order', tiedPages],
  ['keeps the newest maxItems of a pair', trimming],
  ['trims atomically under concurrent appends', concurrentTrimming],
  ['hides what is older than notBefore', retention],
  ['marks only what was unread and answers how many', marking],
  ['keeps the read instant of an appended item', appendedAsRead],
  ['keeps tenants and users apart', isolation],
  ['replaces the item of an id it already holds', replacedId]
]

/**
 * The obligations of an `IInboxStore`.
 *
 * @param createStore - Builds the store under test; called once per case.
 * @returns One case per obligation, each with its own tenants and users.
 */
export function inboxStoreContract(createStore: InboxStoreFactory): InboxStoreContractCase[] {
  return CASES.map(([name, body]) => ({
    name,
    run: async (): Promise<void> => {
      const run = randomUUID()
      await body(await createStore(), {
        tenantId: `contract-tenant-a-${run}`,
        otherTenantId: `contract-tenant-b-${run}`,
        userId: 'contract-user-1',
        otherUserId: 'contract-user-2',
        now: Date.now()
      })
    }
  }))
}
