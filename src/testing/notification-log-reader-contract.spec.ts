/**
 * @fileoverview Proves the log reader contract: the reference repository passes every case, and a
 * reader broken in one rule fails the case that holds it.
 * @layer test
 */

import { InMemoryNotificationLogRepository } from '../server/providers/in-memory-notification-log.repository'
import { NotificationException } from '../server/errors/notification-exception'
import type {
  INotificationLogReader,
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
  query: NotificationLogQuery
) => Promise<NotificationLogPage>

/** The catalog key of a refusal the reference repository raised. */
const codeKey = (error: unknown): 'INVALID_QUERY' | 'LIMIT_EXCEEDED' =>
  (error as { code: string }).code === 'notification.limit_exceeded'
    ? 'LIMIT_EXCEEDED'
    : 'INVALID_QUERY'

const fresh = (): InMemoryNotificationLogRepository => new InMemoryNotificationLogRepository()

/** The reference repository with the reader's answer changed by `answer`. */
function through(answer: Answer): () => {
  writer: InMemoryNotificationLogRepository
  reader: INotificationLogReader
} {
  return () => {
    const store = fresh()
    return { writer: store, reader: { query: (query) => answer(store, query) } }
  }
}

/** One broken reader per rule: what it does, how it answers, and the only case it must fail. */
const BROKEN: Array<[string, Answer, string]> = [
  [
    'answers the oldest entry first',
    async (inner, query) => {
      const page = await inner.query(query)
      return { ...page, items: [...page.items].reverse() }
    },
    ORDER
  ],
  [
    'never answers a cursor',
    async (inner, query) => ({ ...(await inner.query(query)), nextCursor: null }),
    ORDER
  ],
  [
    'answers a cursor after the last page',
    async (inner, query) => ({ ...(await inner.query(query)), nextCursor: '1' }),
    PAGES
  ],
  [
    'answers every tenant to a tenant read',
    (inner, query) => inner.query({ ...query, tenantId: null }),
    TENANTS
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
    CLASSES
  ],
  [
    'ignores the channel and verb filters',
    (inner, query) => {
      const { channels: _channels, verbs: _verbs, ...rest } = query
      return inner.query(rest)
    },
    FILTERS
  ],
  [
    'includes the end of the window',
    (inner, query) => inner.query({ ...query, to: query.to + 1 }),
    FILTERS
  ],
  [
    'drops the duration',
    async (inner, query) => {
      const page = await inner.query(query)
      return {
        ...page,
        items: page.items.map(({ durationMs: _durationMs, ...rest }) => rest)
      }
    },
    FIELDS
  ],
  [
    'returns metadata',
    async (inner, query) => {
      const page = await inner.query(query)
      return { ...page, items: page.items.map((item) => ({ ...item, metadata: { a: 1 } })) }
    },
    FIELDS
  ],
  [
    'refuses with the right code but never names the field',
    async (inner, query) => {
      try {
        return await inner.query(query)
      } catch (error) {
        throw new NotificationException(codeKey(error))
      }
    },
    REFUSALS
  ],
  [
    'refuses by echoing the whole query',
    async (inner, query) => {
      try {
        return await inner.query(query)
      } catch (error) {
        const echoed = Object.values(query).map(String).join(' ')
        throw new NotificationException(codeKey(error), { field: 'limit' }, undefined, echoed)
      }
    },
    REFUSALS
  ],
  [
    'clamps a limit instead of refusing it',
    (inner, query) => inner.query({ ...query, limit: Math.min(Math.max(query.limit, 1), 100) }),
    REFUSALS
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

  describe.each(BROKEN)('a reader that %s', (_what, answer, caseName) => {
    const cases = notificationLogReaderContract(through(answer))

    it(`should fail "${caseName}"`, async () => {
      const held = cases.find((one) => one.name === caseName)

      await expect(held?.run()).rejects.toThrow('INotificationLogReader contract violated')
    })
  })

  it('should name every case it proves is able to fail', () => {
    const names = notificationLogReaderContract(through((inner, query) => inner.query(query))).map(
      (one) => one.name
    )

    expect(new Set(BROKEN.map(([, , name]) => name))).toEqual(new Set(names))
  })
})
