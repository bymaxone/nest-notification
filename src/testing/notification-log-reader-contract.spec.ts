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

import { PLATFORM_CASE_NAMES, PLATFORM_QUERIES } from './__tests__/platform-case-names'
import { notificationLogReaderContract } from './notification-log-reader-contract'

const ORDER = 'answers the newest entry first and walks every page once with the cursor'
const PAGES = 'answers no cursor after the last page and nothing for an empty window'
const TENANTS = 'keeps tenants apart and answers every tenant to a platform read'
const CLASSES = 'keeps deliveries and activity in separate lists, and an in_app entry is activity'
const FILTERS =
  'filters by channel, verb and purpose, and by a window that includes from and excludes to'
const FIELDS = 'returns the duration and the error code it was given and never the metadata'
const REFUSALS = 'refuses a malformed query by naming the field, never by echoing it'
const TIES = 'orders entries of one millisecond by when they were written'
const BLANK = 'refuses a tenant id that cannot identify a tenant'
const MOVES = 'keeps a cursor from moving a read to another tenant or class'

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

/** A reader that pages by offset over the whole list, which it orders itself. */
const ordering =
  (order: (items: NotificationLogEntry[]) => NotificationLogEntry[]): Answer =>
  async (inner, query) => {
    const { items } = await inner.query({ ...without(query, 'cursor'), limit: 100 })
    const all = order([...items])
    const start = query.cursor === undefined ? 0 : Number(query.cursor)
    const end = start + query.limit
    return { items: all.slice(start, end), nextCursor: end < all.length ? String(end) : null }
  }

/** A reader that takes the timestamp of the last entry of a page as its cursor. */
const pagingByTime: Answer = async (inner, query) => {
  const { items } = await inner.query({ ...without(query, 'cursor'), limit: 100 })
  const before = query.cursor === undefined ? Infinity : Number(query.cursor)
  const rest = items.filter((item) => item.timestamp < before)
  const page = rest.slice(0, query.limit)
  const last = page.at(-1)
  return {
    items: page,
    nextCursor: rest.length > page.length && last ? String(last.timestamp) : null
  }
}

/** A reader that lets a blank tenant id through as a tenant with no entry. */
const acceptingTenant =
  (blank: (id: string) => boolean): Answer =>
  async (inner, query) =>
    query.tenantId !== null && blank(query.tenantId)
      ? { items: [], nextCursor: null }
      : inner.query(query)

/** A reader that reads the `key` a cursor was issued for, whatever the query now asks. */
const trusting = (key: 'tenantId' | 'entryClass'): Answer => {
  const issued = new Map<string, NotificationLogQuery>()
  return async (inner, query) => {
    const source = query.cursor === undefined ? undefined : issued.get(query.cursor)
    const page = await inner.query(source ? { ...query, [key]: source[key] } : query)
    if (page.nextCursor !== null) {
      issued.set(page.nextCursor, query)
    }
    return page
  }
}

/** A reader that refuses a cursor asked for under a tenant or class other than the issued one. */
const bindingCursors = (): Answer => {
  const issued = new Map<string, string>()
  return async (inner, query) => {
    const scope = `${query.tenantId}/${query.entryClass}`
    if (query.cursor !== undefined && issued.get(query.cursor) !== scope) {
      throw new NotificationException('INVALID_QUERY', { field: 'cursor' })
    }
    const page = await inner.query(query)
    if (page.nextCursor !== null) {
      issued.set(page.nextCursor, scope)
    }
    return page
  }
}

/** A reader that never answers a cursor, so a page that is not the last cannot be followed. */
const withoutCursor: Answer = async (inner, query) => ({
  ...(await inner.query(query)),
  nextCursor: null
})

/** A reader that answers its first item twice to a read with a cursor in the `entryClass` list. */
const repeating =
  (entryClass: NotificationLogQuery['entryClass']): Answer =>
  async (inner, query) => {
    const page = await inner.query(query)
    const [first] = page.items
    return query.cursor !== undefined && query.entryClass === entryClass && first
      ? { ...page, items: [first, ...page.items] }
      : page
  }

/** A reader that answers a first page of ten without its last entry, as if the entry were lost. */
const losingLast: Answer = async (inner, query) => {
  const page = await inner.query(query)
  return query.cursor === undefined && query.limit === 10
    ? { ...page, items: page.items.slice(0, -1) }
    : page
}

/** A reader that answers a first page of ten under the tenant of a stranger. */
const answeringStranger: Answer = async (inner, query) => {
  const page = await inner.query(query)
  return query.cursor === undefined && query.limit === 10
    ? { ...page, items: page.items.map((item) => ({ ...item, tenantId: 'a-stranger' })) }
    : page
}

/** A reader that answers a first page of ten with its first entry under the tenant of a stranger. */
const mixingStranger: Answer = async (inner, query) => {
  const page = await inner.query(query)
  return query.cursor === undefined && query.limit === 10
    ? {
        ...page,
        items: page.items.map((item, index) =>
          index === 0 ? { ...item, tenantId: 'a-stranger' } : item
        )
      }
    : page
}

/** `levels` objects, one inside the next, the innermost holding a string. */
const nest = (levels: number): Record<string, unknown> => {
  let value: Record<string, unknown> = { inner: 'leaf' }
  for (let level = 1; level < levels; level += 1) {
    value = { inner: value }
  }
  return value
}

/** A reader that returns every item with a value of `levels` nested objects under `details`. */
const nestedDetails = (levels: number): Answer =>
  mapItems((item) => ({ ...item, details: nest(levels) }))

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
  ],
  [
    'echoes the query inside a nested value of the refusal details',
    refusing((error, query) => {
      throw new NotificationException(codeKey(error), {
        field: fieldOf(error),
        echoed: { query: [query.purpose] }
      })
    }),
    REFUSALS,
    'a limit of 0'
  ],
  [
    'answers equal timestamps oldest written first',
    ordering((items) => items.sort((a, b) => a.timestamp - b.timestamp).reverse()),
    TIES,
    'entries of one millisecond must come newest written first, got a,b,c'
  ],
  [
    'pages by the timestamp of the last entry',
    pagingByTime,
    TIES,
    'entries of one millisecond must come newest written first, got c,b'
  ],
  ['answers an empty tenant id', acceptingTenant((id) => id === ''), BLANK, 'an empty tenant id'],
  [
    'answers a whitespace tenant id',
    acceptingTenant((id) => id !== '' && id.trim() === ''),
    BLANK,
    'a whitespace tenant id'
  ],
  [
    'answers no cursor to a page that is not the last',
    withoutCursor,
    MOVES,
    'a page of one entry out of two must answer a cursor'
  ],
  [
    'reads the tenant a cursor was issued for',
    trusting('tenantId'),
    MOVES,
    'a cursor must not move a read to another tenant'
  ],
  [
    'reads the class a cursor was issued for',
    trusting('entryClass'),
    MOVES,
    'a cursor must not move a read to another class'
  ],
  [
    'loses an entry of the tenant it is asked for',
    losingLast,
    MOVES,
    'a read of a tenant must answer the two entries it holds'
  ],
  [
    'answers the entries of another tenant',
    answeringStranger,
    MOVES,
    'a read of a tenant must answer the two entries it holds'
  ],
  [
    'answers one entry of another tenant among its own',
    mixingStranger,
    MOVES,
    'a read of a tenant must answer the two entries it holds'
  ],
  [
    'repeats an entry to a cursor from another tenant',
    repeating('delivery'),
    MOVES,
    'a read with a cursor from another tenant must not repeat an entry'
  ],
  [
    'repeats an entry to a cursor from another class',
    repeating('activity'),
    MOVES,
    'a read with a cursor from another class must not repeat an entry'
  ],
  [
    'returns a value nested 65 levels deep',
    nestedDetails(64),
    FIELDS,
    'a returned value must not nest deeper than 64 levels'
  ],
  [
    'returns a value nested 10000 levels deep',
    nestedDetails(10_000),
    FIELDS,
    'a returned value must not nest deeper than 64 levels'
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
  ],
  ['refuses a cursor asked for under another tenant or class', bindingCursors(), MOVES],
  ['returns a value nested 64 levels deep', nestedDetails(63), FIELDS]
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

  it('should let a reader that fails on a cursor from elsewhere fail with its own error', async () => {
    const held = notificationLogReaderContract(
      through(async (inner, query) => {
        if (query.cursor !== undefined) {
          throw new Error('boom')
        }
        return inner.query(query)
      })
    ).find((one) => one.name === MOVES)

    await expect(held?.run()).rejects.toThrow(new Error('boom'))
  })

  it('should name every case it proves is able to fail', () => {
    const names = notificationLogReaderContract(through((inner, query) => inner.query(query))).map(
      (one) => one.name
    )

    expect(
      new Set([...BROKEN.map(([, , name]) => name), ...PLATFORM_CASE_NAMES, PLATFORM_QUERIES])
    ).toEqual(new Set(names))
  })
})
