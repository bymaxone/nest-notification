/**
 * @fileoverview Proves the log reader contract: the reference repository passes every case, and a
 * reader broken in one rule fails the case that holds it.
 * @layer test
 */

import { InMemoryNotificationLogRepository } from '../server/providers/in-memory-notification-log.repository'
import { NotificationException } from '../server/errors/notification-exception'
import type {
  INotificationLogReader,
  INotificationLogRepository,
  NotificationLogEntry,
  NotificationLogPage,
  NotificationLogQuery
} from '../server/interfaces/notification-log-repository.interface'

import { notificationLogReaderContract } from './notification-log-reader-contract'

const ORDER = 'answers the newest entry first and walks every page once with the cursor'
const PAGES = 'answers no cursor after the last page and nothing for an empty window'
const TENANTS = 'keeps tenants apart and answers every tenant to a platform read'
const CLASSES = 'keeps deliveries and activity in separate lists, and an in_app entry is activity'
const FILTERS =
  'filters by channel, verb and purpose, and by a window that includes from and excludes to'
const FIELDS = 'returns the duration and the error code it was given and never the metadata'
const REFUSALS = 'refuses a malformed query by naming the field, never by echoing it'

type Answer = (
  inner: INotificationLogReader,
  query: NotificationLogQuery,
  written: readonly NotificationLogEntry[]
) => Promise<NotificationLogPage>

/** The catalog key of a refusal the reference repository raised. */
const codeKey = (error: unknown): 'INVALID_QUERY' | 'LIMIT_EXCEEDED' =>
  (error as { code: string }).code === 'notification.limit_exceeded'
    ? 'LIMIT_EXCEEDED'
    : 'INVALID_QUERY'

const fresh = (): InMemoryNotificationLogRepository => new InMemoryNotificationLogRepository()

/** The reference repository with the reader's answer changed by `answer`. */
function through(answer: Answer): () => {
  writer: INotificationLogRepository
  reader: INotificationLogReader
} {
  return () => {
    const store = fresh()
    const written: NotificationLogEntry[] = []
    const writer: INotificationLogRepository = {
      name: 'recording',
      create: async (entry) => {
        written.push(entry)
        await store.create(entry)
      }
    }
    return { writer, reader: { query: (query) => answer(store, query, written) } }
  }
}

/** The field the reference repository named when it refused. */
const fieldOf = (error: unknown): string =>
  String(
    (error as { getResponse(): { error: { details: { field: string } } } }).getResponse().error
      .details.field
  )

/** A reader that runs the reference and changes only how it refuses. */
const refusing =
  (rethrow: (error: unknown, query: NotificationLogQuery) => never): Answer =>
  async (inner, query) => {
    try {
      return await inner.query(query)
    } catch (error) {
      return rethrow(error, query)
    }
  }

const without = (query: NotificationLogQuery, ...keys: Array<keyof NotificationLogQuery>) =>
  Object.fromEntries(
    Object.entries(query).filter(([key]) => !keys.includes(key as keyof NotificationLogQuery))
  ) as unknown as NotificationLogQuery

const mapItems =
  (change: (item: NotificationLogEntry) => NotificationLogEntry): Answer =>
  async (inner, query) => {
    const page = await inner.query(query)
    return { ...page, items: page.items.map(change) }
  }

const omit = (item: NotificationLogEntry, key: keyof NotificationLogEntry): NotificationLogEntry =>
  Object.fromEntries(
    Object.entries(item).filter(([name]) => name !== key)
  ) as unknown as NotificationLogEntry

/**
 * One broken reader per rule, and per half of a rule held by two conditions: what it does, how it
 * answers, the case it must fail and the violation that case must name.
 */
const BROKEN: Array<[string, Answer, string, string]> = [
  [
    'answers the oldest entry first',
    async (inner, query) => {
      const page = await inner.query(query)
      return { ...page, items: [...page.items].reverse() }
    },
    ORDER,
    'the pages must hold 4,3,2,1,0 in turn, got 3,4,1,2,0'
  ],
  [
    'never answers a cursor',
    async (inner, query) => ({ ...(await inner.query(query)), nextCursor: null }),
    ORDER,
    'the pages must hold 4,3,2,1,0 in turn, got 4,3'
  ],
  [
    'answers a cursor for ever',
    async (inner, query) => ({ ...(await inner.query(query)), nextCursor: '1' }),
    ORDER,
    'the pages must hold 4,3,2,1,0 in turn, got 4,3'
  ],
  [
    'answers the first page for every cursor',
    async (inner, query) => ({ ...(await inner.query(without(query, 'cursor'))), nextCursor: '1' }),
    ORDER,
    'the pages must hold 4,3,2,1,0 in turn, got 4,3,4,3,4,3,4,3,4,3'
  ],
  [
    'answers a cursor after the last page',
    async (inner, query) => ({ ...(await inner.query(query)), nextCursor: '1' }),
    PAGES,
    'one entry, no cursor'
  ],
  [
    'answers a cursor after a page that ended exactly full',
    async (inner, query) => {
      const page = await inner.query(query)
      return page.items.length === query.limit ? { ...page, nextCursor: '1' } : page
    },
    PAGES,
    'one entry, no cursor'
  ],
  [
    'answers no item for a single entry',
    async (inner, query) => ({ ...(await inner.query(query)), items: [] }),
    PAGES,
    'one entry, one item'
  ],
  [
    'answers an item for an empty window',
    (inner, query) =>
      inner.query(
        query.to - query.from === 100 ? { ...query, from: 0, to: query.to + 1e6 } : query
      ),
    PAGES,
    'an empty window has no item'
  ],
  [
    'answers a cursor for an empty window only',
    async (inner, query) => {
      const page = await inner.query(query)
      return { ...page, nextCursor: page.items.length === 0 ? '1' : null }
    },
    PAGES,
    'an empty window has no cursor'
  ],
  [
    'answers every tenant to a tenant read',
    (inner, query) => inner.query({ ...query, tenantId: null }),
    TENANTS,
    'the tenant sees its own entry only'
  ],
  [
    'answers one tenant only to a platform read',
    async (inner, query) => {
      const page = await inner.query(query)
      return query.tenantId === null ? { ...page, items: page.items.slice(0, 1) } : page
    },
    TENANTS,
    'a platform read holds the entries of both tenants'
  ],
  [
    'answers both lists to either',
    async (inner, query) => {
      const other = await inner.query({
        ...query,
        entryClass: query.entryClass === 'delivery' ? 'activity' : 'delivery'
      })
      const own = await inner.query(query)
      return { items: [...own.items, ...other.items], nextCursor: null }
    },
    CLASSES,
    'the delivery list holds the send only'
  ],
  [
    'answers no in_app entry as activity',
    async (inner, query) => {
      const page = await inner.query(query)
      return { ...page, items: page.items.filter((item) => item.channel !== 'in_app') }
    },
    CLASSES,
    'the activity list holds the device change and the in_app entry'
  ],
  [
    'ignores the channel filter',
    (inner, query) => inner.query(without(query, 'channels')),
    FILTERS,
    'by channel'
  ],
  [
    'ignores the verb filter',
    (inner, query) => inner.query(without(query, 'verbs')),
    FILTERS,
    'by verb'
  ],
  [
    'ignores the purpose filter',
    (inner, query) => inner.query(without(query, 'purpose')),
    FILTERS,
    'by purpose'
  ],
  [
    'includes the end of the window',
    (inner, query) => inner.query({ ...query, to: query.to + 1 }),
    FILTERS,
    'from is included and to is excluded'
  ],
  [
    'answers no entry for a written one',
    async (inner, query) => ({ ...(await inner.query(query)), items: [] }),
    FIELDS,
    'the entry must be returned'
  ],
  [
    'drops the duration',
    mapItems((item) => omit(item, 'durationMs')),
    FIELDS,
    'the duration must be kept'
  ],
  [
    'drops the error code',
    mapItems((item) => omit(item, 'errorCode')),
    FIELDS,
    'the error code must be kept'
  ],
  [
    'drops the recipient',
    mapItems((item) => omit(item, 'recipient')),
    FIELDS,
    'the recipient must be kept'
  ],
  [
    'drops the provider name',
    mapItems((item) => omit(item, 'providerName')),
    FIELDS,
    'the provider name must be kept'
  ],
  [
    'returns the metadata it was given',
    async (inner, query, written) => {
      const page = await inner.query(query)
      const items = page.items.map((item) => {
        const metadata = written.find((one) => one.timestamp === item.timestamp)?.metadata
        return metadata === undefined ? item : { ...item, metadata }
      })
      return { ...page, items }
    },
    FIELDS,
    'metadata must not be returned'
  ],
  [
    'returns the metadata under another name',
    async (inner, query, written) => {
      const page = await inner.query(query)
      const items = page.items.map((item) => {
        const metadata = written.find((one) => one.timestamp === item.timestamp)?.metadata
        return metadata === undefined ? item : { ...item, details: metadata }
      })
      return { ...page, items }
    },
    FIELDS,
    'no field may carry the metadata'
  ],
  [
    'returns the metadata nested deeper under another name',
    async (inner, query, written) => {
      const page = await inner.query(query)
      const items = page.items.map((item) => {
        const metadata = written.find((one) => one.timestamp === item.timestamp)?.metadata
        return metadata === undefined
          ? item
          : { ...item, details: { nested: { deeper: metadata } } }
      })
      return { ...page, items }
    },
    FIELDS,
    'no field may carry the metadata'
  ],
  [
    'returns the metadata inside a cyclic value in an array',
    async (inner, query, written) => {
      const page = await inner.query(query)
      const items = page.items.map((item) => {
        const metadata = written.find((one) => one.timestamp === item.timestamp)?.metadata
        if (metadata === undefined) {
          return item
        }
        const loop: Record<string, unknown> = {}
        loop.self = loop
        loop.metadata = metadata
        return { ...item, details: { list: [loop] } }
      })
      return { ...page, items }
    },
    FIELDS,
    'no field may carry the metadata'
  ],
  [
    'refuses with the right code but never names the field',
    refusing((error) => {
      throw new NotificationException(codeKey(error))
    }),
    REFUSALS,
    'a limit of 0'
  ],
  [
    'refuses by echoing the query in the message',
    refusing((error, query) => {
      const echoed = Object.values(query).map(String).join(' ')
      throw new NotificationException(codeKey(error), { field: fieldOf(error) }, undefined, echoed)
    }),
    REFUSALS,
    'a limit of 0'
  ],
  [
    'refuses by echoing the query in the details',
    refusing((error, query) => {
      throw new NotificationException(codeKey(error), {
        field: fieldOf(error),
        echoed: Object.values(query).map(String).join(' ')
      })
    }),
    REFUSALS,
    'a limit of 0'
  ],
  [
    'refuses with an error that has no response',
    refusing((error) => {
      throw Object.assign(new Error('refused'), {
        code: codeKey(error),
        getResponse: () => undefined
      })
    }),
    REFUSALS,
    'a limit of 0'
  ],
  [
    'refuses with a plain error',
    refusing(() => {
      throw new Error('refused')
    }),
    REFUSALS,
    'a limit of 0'
  ],
  [
    'refuses every query with the same code',
    refusing((error) => {
      throw new NotificationException('INVALID_QUERY', { field: fieldOf(error) })
    }),
    REFUSALS,
    'a limit above the bound'
  ],
  [
    'clamps a limit instead of refusing it',
    (inner, query) => inner.query({ ...query, limit: Math.min(Math.max(query.limit, 1), 100) }),
    REFUSALS,
    'a limit of 0'
  ],
  [
    'clamps a limit above the bound only',
    (inner, query) => inner.query({ ...query, limit: Math.min(query.limit, 100) }),
    REFUSALS,
    'a limit above the bound'
  ],
  [
    'swaps from and to instead of refusing',
    (inner, query) =>
      inner.query(query.from > query.to ? { ...query, from: query.to, to: query.from } : query),
    REFUSALS,
    'from after to'
  ],
  [
    'answers from a cursor it never issued',
    (inner, query) => inner.query(without(query, 'cursor')),
    REFUSALS,
    'a cursor not issued'
  ],
  [
    'answers an empty channel list',
    (inner, query) =>
      inner.query(query.channels?.length === 0 ? without(query, 'channels') : query),
    REFUSALS,
    'an empty channel list'
  ]
]

/** Readers that differ from the reference in a way the contract allows: each must pass its case. */
const ALLOWED: Array<[string, Answer, string]> = [
  [
    'names from when it refuses from after to',
    refusing((error) => {
      throw new NotificationException(codeKey(error), {
        field: fieldOf(error) === 'to' ? 'from' : fieldOf(error)
      })
    }),
    REFUSALS
  ],
  [
    'answers an entry of a stranger to a platform read',
    async (inner, query) => {
      const page = await inner.query(query)
      const [first] = page.items
      return query.tenantId === null && first
        ? { ...page, items: [...page.items, { ...first, tenantId: 'a-stranger' }] }
        : page
    },
    TENANTS
  ]
]

describe('notificationLogReaderContract', () => {
  describe('the reference repository', () => {
    for (const { name, run } of notificationLogReaderContract(() => {
      const store = fresh()
      return { writer: store, reader: store }
    })) {
      it(`should ${name}`, run)
    }
  })

  describe.each(BROKEN)('a reader that %s', (_what, answer, caseName, message) => {
    const cases = notificationLogReaderContract(through(answer))

    it(`should fail "${caseName}" with "${message}"`, async () => {
      const held = cases.find((one) => one.name === caseName)

      await expect(held?.run()).rejects.toThrow(
        new Error(`INotificationLogReader contract violated: ${message}`)
      )
    })
  })

  describe.each(ALLOWED)('a reader that %s', (_what, answer, caseName) => {
    it(`should pass "${caseName}"`, async () => {
      const held = notificationLogReaderContract(through(answer)).find(
        (one) => one.name === caseName
      )

      await expect(held?.run()).resolves.toBeUndefined()
    })
  })

  it('should name every case it proves is able to fail', () => {
    const names = notificationLogReaderContract(through((inner, query) => inner.query(query))).map(
      (one) => one.name
    )

    expect(new Set(BROKEN.map(([, , name]) => name))).toEqual(new Set(names))
  })
})
