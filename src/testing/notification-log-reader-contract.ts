/**
 * @fileoverview Behaviour every `INotificationLogReader` must show, as named cases a test runner
 * can run.
 * @layer testing
 */

import { randomUUID } from 'node:crypto'

import type {
  INotificationLogReader,
  INotificationLogRepository,
  NotificationLogEntry,
  NotificationLogPage,
  NotificationLogQuery
} from '../server/interfaces/notification-log-repository.interface'

/**
 * One rule of the reader contract. Among them: a store refuses a cursor it never issued, naming the
 * field and never echoing the value; a consumer paging with a cursor relies on that refusal.
 */
export interface NotificationLogReaderContractCase {
  name: string
  run: () => Promise<void>
}

/** The pair under test: what writes entries and what reads them back (often one object). */
export interface NotificationLogReaderUnderTest {
  writer: INotificationLogRepository
  reader: INotificationLogReader
}

/** Builds the pair under test; called once per case. */
export type NotificationLogReaderFactory = () => NotificationLogReaderUnderTest

interface Scope {
  tenantId: string
  otherTenantId: string
  now: number
}

type Case = readonly [
  string,
  (under: NotificationLogReaderUnderTest, scope: Scope) => Promise<void>
]

function check(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(`INotificationLogReader contract violated: ${message}`)
  }
}

function newScope(): Scope {
  return {
    tenantId: randomUUID(),
    otherTenantId: randomUUID(),
    now: Date.now()
  }
}

/** An email delivery of the scope's tenant, `age` milliseconds after the scope began. */
function entry(
  scope: Scope,
  age: number,
  change: Partial<NotificationLogEntry> = {}
): NotificationLogEntry {
  return {
    timestamp: scope.now + age,
    tenantId: scope.tenantId,
    channel: 'email',
    verb: 'sent',
    recipient: 'j***@example.com',
    providerName: 'p',
    ...change
  }
}

function query(scope: Scope, change: Partial<NotificationLogQuery> = {}): NotificationLogQuery {
  return {
    tenantId: scope.tenantId,
    entryClass: 'delivery',
    from: scope.now - 1,
    to: scope.now + 1_000_000,
    limit: 10,
    ...change
  }
}

/** Every entry of the scope's delivery list, two to a page, followed through the cursor. */
async function walk(reader: INotificationLogReader, scope: Scope): Promise<NotificationLogEntry[]> {
  const seen: NotificationLogEntry[] = []
  let cursor: string | undefined
  for (let pages = 0; pages < 5; pages += 1) {
    const page = await reader.query(query(scope, { limit: 2, ...(cursor ? { cursor } : {}) }))
    seen.push(...page.items)
    if (page.nextCursor === null) {
      break
    }
    cursor = page.nextCursor
  }
  return seen
}

/** A value no refusal may carry: it is planted in the query and must never come back. */
const PLANTED = 'planted-by-the-contract-7f3a'

/** The most objects one inside another that a returned value may hold, the item itself counted. */
const MAX_DEPTH = 64

/**
 * Whether `planted` is in `value`, or sits at any depth inside it, in an object or an array. An object
 * is entered once, so a reader's cyclic value ends the walk instead of overflowing the stack, and a
 * value nested deeper than {@link MAX_DEPTH} fails the contract instead of overflowing it.
 */
function carries(
  value: unknown,
  planted: string,
  seen = new WeakSet<object>(),
  depth = 0
): boolean {
  if (typeof value === 'string') {
    return value.includes(planted)
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return false
  }
  check(depth < MAX_DEPTH, `a returned value must not nest deeper than ${MAX_DEPTH} levels`)
  seen.add(value)
  return Object.values(value).some((inner) => carries(inner, planted, seen, depth + 1))
}

/**
 * Whether the read is refused with `code`, names one of `fields`, and carries nothing of `planted`.
 */
async function refused(
  read: () => Promise<unknown>,
  code: string,
  fields: readonly string[],
  key: 'field' | 'parameter' = 'field'
): Promise<boolean> {
  try {
    await read()
    return false
  } catch (error) {
    const {
      code: got,
      message,
      getResponse
    } = error as {
      code?: unknown
      message?: unknown
      getResponse?: () => { error?: { details?: Record<string, unknown> | null } }
    }
    const details = getResponse?.call(error)?.error?.details
    const named = key === 'field' ? details?.field : details?.parameter
    const carried = [message, ...Object.values(details ?? {})].some((part) =>
      carries(part, PLANTED)
    )
    return got === code && typeof named === 'string' && fields.includes(named) && !carried
  }
}

/**
 * What the read answers, or nothing when the store refuses the cursor as one it did not issue; any
 * other failure is the reader's own and ends the case.
 */
async function answered(read: () => Promise<NotificationLogPage>): Promise<NotificationLogEntry[]> {
  try {
    return (await read()).items
  } catch (error) {
    if ((error as { code?: unknown }).code === 'notification.invalid_query') {
      return []
    }
    throw error
  }
}

/** Whether no two of the entries are the same instant, which the contract's entries never share. */
function isDistinct(items: readonly NotificationLogEntry[]): boolean {
  return new Set(items.map((item) => item.timestamp)).size === items.length
}

async function ages(
  under: NotificationLogReaderUnderTest,
  params: NotificationLogQuery,
  scope: Scope
): Promise<number[]> {
  const page = await under.reader.query(params)
  return page.items.map((item) => item.timestamp - scope.now)
}

/**
 * The platform's own entries are one list shared by every scope, so a case marks its entries with a
 * purpose of its own and reads through it.
 */
function platformEntry(
  scope: Scope,
  age: number,
  change: Partial<NotificationLogEntry> = {}
): NotificationLogEntry {
  return entry(scope, age, { tenantId: null, purpose: scope.tenantId, ...change })
}

function platformQuery(
  scope: Scope,
  change: Partial<Omit<NotificationLogQuery, 'tenantId'>> = {}
): Omit<NotificationLogQuery, 'tenantId'> {
  const { tenantId: _tenantId, ...rest } = query(scope, { purpose: scope.tenantId, ...change })
  return rest
}

/**
 * Wraps a case that applies to a reader that can read the platform's entries: a reader without
 * `listPlatformEntries` does not offer that read, so the case has nothing to check.
 */
function whenPlatformReadable(
  run: (
    under: NotificationLogReaderUnderTest & { reader: Required<INotificationLogReader> },
    scope: Scope
  ) => Promise<void>
): Case[1] {
  return async (under, scope): Promise<void> => {
    if (typeof under.reader.listPlatformEntries === 'function') {
      await run(under as never, scope)
    }
  }
}

/**
 * The case of a reader that does not offer `listPlatformEntries`: the platform's entry is written
 * all the same, and no query it does offer may answer it, whichever tenant the query names.
 */
const PLATFORM_UNREAD_CASE: Case = [
  'keeps a platform entry out of every query of a reader that cannot read the platform',
  async ({ writer, reader }, scope): Promise<void> => {
    if (typeof reader.listPlatformEntries === 'function') {
      return
    }
    await writer.create(platformEntry(scope, 0))
    const tenants = [
      scope.tenantId,
      scope.otherTenantId,
      null,
      'platform',
      'platform:delivery',
      'delivery',
      'null'
    ]
    for (const tenantId of tenants) {
      const page = await reader.query(query(scope, { tenantId, purpose: scope.tenantId }))
      check(
        page.items.length === 0,
        'a reader that cannot read the platform answers its entry to no query'
      )
    }
  }
]

/** The cases of a reader that offers `listPlatformEntries`. */
const PLATFORM_CASES: readonly Case[] = [
  [
    "reads the platform entry and no tenant's, newest first",
    whenPlatformReadable(async ({ writer, reader }, scope): Promise<void> => {
      await writer.create(platformEntry(scope, 0))
      await writer.create(entry(scope, 1, { purpose: scope.tenantId }))
      await writer.create(platformEntry(scope, 2))
      const page = await reader.listPlatformEntries(platformQuery(scope))
      check(
        page.items.map((item) => item.timestamp - scope.now).join() === '2,0',
        'the platform read holds the platform entries only, newest first'
      )
      check(
        page.items.every((item) => item.tenantId === null),
        'a platform entry answers a null tenant'
      )
    })
  ],
  [
    'keeps the platform entry out of every tenant list and out of the cross-tenant read',
    whenPlatformReadable(async ({ writer, reader }, scope): Promise<void> => {
      await writer.create(platformEntry(scope, 0))
      await writer.create(entry(scope, 1))
      const own = await reader.query(query(scope))
      const other = await reader.query(query(scope, { tenantId: scope.otherTenantId }))
      const all = await reader.query(query(scope, { tenantId: null, purpose: scope.tenantId }))
      check(own.items.length === 1, 'a tenant does not read a platform entry')
      check(other.items.length === 0, 'another tenant does not read a platform entry')
      check(all.items.length === 0, 'the cross-tenant read holds the entries of tenants only')
    })
  ],
  [
    'keeps a tenant named like the platform apart from it',
    whenPlatformReadable(async ({ writer, reader }, scope): Promise<void> => {
      const names = ['platform', 'platform:delivery', 'delivery', 'null', 'a,b']
      await writer.create(platformEntry(scope, 0))
      for (const tenantId of names) {
        await writer.create(entry(scope, 1, { tenantId, purpose: scope.tenantId }))
      }
      const platform = await reader.listPlatformEntries(platformQuery(scope))
      check(
        platform.items.map((item) => item.timestamp - scope.now).join() === '0',
        'a tenant entry is not a platform entry, whatever the tenant is called'
      )
      for (const tenantId of names) {
        const page = await reader.query(query(scope, { tenantId, purpose: scope.tenantId }))
        const owners = page.items.map((item) => item.tenantId)
        check(
          owners.length === 1 && owners[0] === tenantId,
          "a tenant named like the platform reads its own entry and not the platform's"
        )
      }
    })
  ],
  [
    'pages the platform entries with a cursor and answers none for an empty window',
    whenPlatformReadable(async ({ writer, reader }, scope): Promise<void> => {
      for (let age = 0; age < 3; age += 1) {
        await writer.create(platformEntry(scope, age))
      }
      const first = await reader.listPlatformEntries(platformQuery(scope, { limit: 2 }))
      check(first.items.length === 2 && first.nextCursor !== null, 'a full page has a cursor')
      const second = await reader.listPlatformEntries(
        platformQuery(scope, { limit: 2, cursor: first.nextCursor })
      )
      check(
        [...first.items, ...second.items].map((item) => item.timestamp - scope.now).join() ===
          '2,1,0',
        'the pages hold every platform entry once'
      )
      check(second.nextCursor === null, 'the last page has no cursor')
      const none = await reader.listPlatformEntries(
        platformQuery(scope, { from: scope.now + 500, to: scope.now + 600 })
      )
      check(none.items.length === 0 && none.nextCursor === null, 'an empty window has no item')
    })
  ],
  [
    'refuses a platform read with a cursor it never issued, without echoing it',
    whenPlatformReadable(async ({ reader }, scope): Promise<void> => {
      check(
        await refused(
          () => reader.listPlatformEntries(platformQuery(scope, { cursor: PLANTED })),
          'notification.invalid_query',
          ['cursor']
        ),
        'a cursor the store never issued is refused as INVALID_QUERY naming the cursor'
      )
    })
  ]
]

const CASES: readonly Case[] = [
  [
    'answers the newest entry first and walks every page once with the cursor',
    async ({ writer, reader }, scope): Promise<void> => {
      for (let age = 0; age < 5; age += 1) {
        await writer.create(entry(scope, age))
      }
      const seen = (await walk(reader, scope)).map((item) => item.timestamp - scope.now)
      check(
        seen.join() === '4,3,2,1,0',
        `the pages must hold 4,3,2,1,0 in turn, got ${seen.join()}`
      )
    }
  ],
  [
    'answers no cursor after the last page and nothing for an empty window',
    async ({ writer, reader }, scope): Promise<void> => {
      await writer.create(entry(scope, 0))
      const all = await reader.query(query(scope, { limit: 1 }))
      check(all.items.length === 1, 'one entry, one item')
      check(all.nextCursor === null, 'one entry, no cursor')
      const none = await reader.query(query(scope, { from: scope.now + 500, to: scope.now + 600 }))
      check(none.items.length === 0, 'an empty window has no item')
      check(none.nextCursor === null, 'an empty window has no cursor')
    }
  ],
  [
    'keeps tenants apart and answers every tenant to a platform read',
    async ({ writer, reader }, scope): Promise<void> => {
      await writer.create(entry(scope, 0))
      await writer.create(entry(scope, 1, { tenantId: scope.otherTenantId }))
      check(
        (await ages({ writer, reader }, query(scope), scope)).join() === '0',
        'the tenant sees its own entry only'
      )
      const platform = await reader.query(query(scope, { tenantId: null }))
      const mine = platform.items.filter(
        (item) => item.tenantId === scope.tenantId || item.tenantId === scope.otherTenantId
      )
      check(mine.length === 2, 'a platform read holds the entries of both tenants')
    }
  ],
  [
    'keeps deliveries and activity in separate lists, and an in_app entry is activity',
    async ({ writer, reader }, scope): Promise<void> => {
      await writer.create(entry(scope, 0))
      await writer.create(entry(scope, 1, { channel: 'push', verb: 'push_device_registered' }))
      await writer.create(entry(scope, 2, { channel: 'in_app', verb: 'skipped' }))
      const delivery = await ages({ writer, reader }, query(scope), scope)
      const activity = await ages(
        { writer, reader },
        query(scope, { entryClass: 'activity' }),
        scope
      )
      check(delivery.join() === '0', 'the delivery list holds the send only')
      check(
        activity.join() === '2,1',
        'the activity list holds the device change and the in_app entry'
      )
    }
  ],
  [
    'filters by channel, verb and purpose, and by a window that includes from and excludes to',
    async ({ writer, reader }, scope): Promise<void> => {
      await writer.create(entry(scope, 0, { purpose: 'welcome' }))
      await writer.create(entry(scope, 10, { channel: 'otp', verb: 'generated' }))
      await writer.create(entry(scope, 20, { verb: 'failed', purpose: 'welcome' }))
      const under = { writer, reader }
      check(
        (await ages(under, query(scope, { channels: ['otp'] }), scope)).join() === '10',
        'by channel'
      )
      check(
        (await ages(under, query(scope, { verbs: ['failed'] }), scope)).join() === '20',
        'by verb'
      )
      check(
        (await ages(under, query(scope, { purpose: 'welcome' }), scope)).join() === '20,0',
        'by purpose'
      )
      const window = query(scope, { from: scope.now + 10, to: scope.now + 20 })
      check(
        (await ages(under, window, scope)).join() === '10',
        'from is included and to is excluded'
      )
    }
  ],
  [
    'returns the duration and the error code it was given and never the metadata',
    async ({ writer, reader }, scope): Promise<void> => {
      await writer.create(
        entry(scope, 0, {
          verb: 'failed',
          durationMs: 42,
          errorCode: 'notification.email_send_failed',
          metadata: { secret: PLANTED }
        })
      )
      const [item] = (await reader.query(query(scope))).items
      check(item !== undefined, 'the entry must be returned')
      check(item.durationMs === 42, 'the duration must be kept')
      check(item.errorCode === 'notification.email_send_failed', 'the error code must be kept')
      check(item.recipient === 'j***@example.com', 'the recipient must be kept')
      check(item.providerName === 'p', 'the provider name must be kept')
      check(!('metadata' in item), 'metadata must not be returned')
      check(!carries(item, PLANTED), 'no field may carry the metadata')
    }
  ],
  [
    'refuses a malformed query by naming the field, never by echoing it',
    async ({ reader }, scope): Promise<void> => {
      const bad = async (
        change: Partial<NotificationLogQuery>,
        code: string,
        ...fields: string[]
      ): Promise<boolean> =>
        refused(() => reader.query(query(scope, { purpose: PLANTED, ...change })), code, fields)
      check(await bad({ limit: 0 }, 'notification.invalid_query', 'limit'), 'a limit of 0')
      check(
        await bad({ limit: 1_000_000 }, 'notification.limit_exceeded', 'limit'),
        'a limit above the bound'
      )
      check(
        await bad(
          { from: scope.now + 5, to: scope.now },
          'notification.invalid_query',
          'from',
          'to'
        ),
        'from after to'
      )
      check(
        await bad({ cursor: PLANTED }, 'notification.invalid_query', 'cursor'),
        'a cursor not issued'
      )
      check(
        await bad({ channels: [] }, 'notification.invalid_query', 'channels'),
        'an empty channel list'
      )
    }
  ],
  [
    'orders entries of one millisecond by when they were written',
    async ({ writer, reader }, scope): Promise<void> => {
      for (const recipient of ['a', 'b', 'c']) {
        await writer.create(entry(scope, 0, { recipient }))
      }
      const seen = (await walk(reader, scope)).map((item) => item.recipient).join()
      check(
        seen === 'c,b,a',
        `entries of one millisecond must come newest written first, got ${seen}`
      )
    }
  ],
  [
    'refuses a tenant id that cannot identify a tenant',
    async ({ reader }, scope): Promise<void> => {
      const blank = async (tenantId: string): Promise<boolean> =>
        refused(
          () => reader.query(query(scope, { tenantId })),
          'notification.invalid_scope_identifier',
          ['tenantId'],
          'parameter'
        )
      check(await blank(''), 'an empty tenant id')
      check(await blank('   '), 'a whitespace tenant id')
    }
  ],
  [
    'keeps a cursor from moving a read to another tenant or class',
    async ({ writer, reader }, scope): Promise<void> => {
      await writer.create(entry(scope, 4, { tenantId: scope.otherTenantId }))
      await writer.create(entry(scope, 0, { tenantId: scope.otherTenantId }))
      await writer.create(entry(scope, 1, { channel: 'push', verb: 'push_device_registered' }))
      await writer.create(entry(scope, 2))
      await writer.create(entry(scope, 3))
      const other = await answered(() =>
        reader.query(query(scope, { tenantId: scope.otherTenantId }))
      )
      check(
        other.length === 2 && other.every((item) => item.tenantId === scope.otherTenantId),
        'a read of a tenant must answer the two entries it holds'
      )
      const { nextCursor: cursor } = await reader.query(query(scope, { limit: 1 }))
      check(cursor !== null, 'a page of one entry out of two must answer a cursor')
      const elsewhere = await answered(() =>
        reader.query(query(scope, { tenantId: scope.otherTenantId, cursor }))
      )
      check(
        elsewhere.every((item) => item.tenantId === scope.otherTenantId),
        'a cursor must not move a read to another tenant'
      )
      check(
        isDistinct(elsewhere),
        'a read with a cursor from another tenant must not repeat an entry'
      )
      const activity = await answered(() =>
        reader.query(query(scope, { entryClass: 'activity', cursor }))
      )
      check(
        activity.every((item) => item.verb === 'push_device_registered'),
        'a cursor must not move a read to another class'
      )
      check(
        isDistinct(activity),
        'a read with a cursor from another class must not repeat an entry'
      )
    }
  ]
]

/**
 * @param createUnderTest - Builds the writer and reader under test.
 * @returns The cases; run each as one test, for example
 * `for (const { name, run } of notificationLogReaderContract(make)) it(name, run)`.
 */
export function notificationLogReaderContract(
  createUnderTest: NotificationLogReaderFactory
): NotificationLogReaderContractCase[] {
  return [...CASES, ...PLATFORM_CASES, PLATFORM_UNREAD_CASE].map(([name, run]) => ({
    name,
    run: () => run(createUnderTest(), newScope())
  }))
}
