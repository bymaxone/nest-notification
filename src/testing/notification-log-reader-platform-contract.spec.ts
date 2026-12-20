/**
 * @fileoverview Proves the platform cases of the log reader contract: the reference repository
 * passes each, a reader without `listPlatformEntries` is held only to the case that no query
 * answers a platform entry, and a reader broken in one rule fails the case that holds it.
 * @layer test
 */

import { InMemoryNotificationLogRepository } from '../server/providers/in-memory-notification-log.repository'
import type {
  INotificationLogReader,
  NotificationLogPage,
  NotificationLogQuery
} from '../server/interfaces/notification-log-repository.interface'

import {
  PLATFORM_APART,
  PLATFORM_CASE_NAMES,
  PLATFORM_CURSOR,
  PLATFORM_NAMED,
  PLATFORM_PAGES,
  PLATFORM_QUERIES,
  PLATFORM_READ
} from './__tests__/platform-case-names'
import {
  notificationLogReaderContract,
  type NotificationLogReaderUnderTest
} from './notification-log-reader-contract'

type PlatformQuery = Omit<NotificationLogQuery, 'tenantId'>

/** What the reference repository answers, to build a broken reader from. */
interface Inner {
  query(params: NotificationLogQuery): Promise<NotificationLogPage>
  platform(params: PlatformQuery): Promise<NotificationLogPage>
}

interface Reader {
  query?: (inner: Inner, params: NotificationLogQuery) => Promise<NotificationLogPage>
  platform?: (inner: Inner, params: PlatformQuery) => Promise<NotificationLogPage>
}

const merged = async (
  ...pages: Array<Promise<NotificationLogPage>>
): Promise<NotificationLogPage> => ({
  items: (await Promise.all(pages))
    .flatMap((page) => page.items)
    .sort((left, right) => right.timestamp - left.timestamp),
  nextCursor: null
})

function through(change: Reader): () => {
  writer: InMemoryNotificationLogRepository
  reader: Required<INotificationLogReader>
} {
  return () => {
    const store = new InMemoryNotificationLogRepository()
    const inner: Inner = {
      query: (params) => store.query(params),
      platform: (params) => store.listPlatformEntries(params)
    }
    const reader = {
      query: (params: NotificationLogQuery) =>
        (change.query ?? ((i, p) => i.query(p)))(inner, params),
      listPlatformEntries: (params: PlatformQuery) =>
        (change.platform ?? ((i, p) => i.platform(p)))(inner, params),
      limits: store.limits
    } as Required<INotificationLogReader>
    return { writer: store, reader }
  }
}

const caseOf = (reader: Reader, name: string) =>
  notificationLogReaderContract(through(reader)).find((one) => one.name === name)

const BROKEN: Array<[string, Reader, string, string]> = [
  [
    'answers the platform entries oldest first',
    {
      platform: async (inner, params) => {
        const page = await inner.platform(params)
        return { ...page, items: [...page.items].reverse() }
      }
    },
    PLATFORM_READ,
    'the platform read holds the platform entries only, newest first'
  ],
  [
    'answers the entries of tenants for the platform',
    { platform: (inner, params) => inner.query({ ...params, tenantId: null }) },
    PLATFORM_READ,
    'the platform read holds the platform entries only, newest first'
  ],
  [
    'answers a platform entry under a tenant',
    {
      platform: async (inner, params) => {
        const page = await inner.platform(params)
        return { ...page, items: page.items.map((item) => ({ ...item, tenantId: 'acme' })) }
      }
    },
    PLATFORM_READ,
    'a platform entry answers a null tenant'
  ],
  [
    'answers one platform entry under a tenant',
    {
      platform: async (inner, params) => {
        const page = await inner.platform(params)
        return {
          ...page,
          items: page.items.map((item, index) =>
            index === 0 ? { ...item, tenantId: 'acme' } : item
          )
        }
      }
    },
    PLATFORM_READ,
    'a platform entry answers a null tenant'
  ],
  [
    'adds the entries of tenants to the platform read',
    {
      platform: (inner, params) =>
        merged(inner.platform(params), inner.query({ ...params, tenantId: null }))
    },
    PLATFORM_READ,
    'the platform read holds the platform entries only, newest first'
  ],
  [
    'adds the platform entries to a tenant read',
    {
      query: (inner, params) =>
        params.tenantId === null
          ? inner.query(params)
          : merged(inner.query(params), inner.platform(params))
    },
    PLATFORM_APART,
    'a tenant does not read a platform entry'
  ],
  [
    'adds the platform entries to the read of a tenant that holds nothing',
    {
      query: async (inner, params) => {
        const page = await inner.query(params)
        return params.tenantId !== null && page.items.length === 0 ? inner.platform(params) : page
      }
    },
    PLATFORM_APART,
    'another tenant does not read a platform entry'
  ],
  [
    'adds the platform entries to the cross-tenant read',
    {
      query: (inner, params) =>
        params.tenantId === null
          ? merged(inner.query(params), inner.platform(params))
          : inner.query(params)
    },
    PLATFORM_APART,
    'the cross-tenant read holds the entries of tenants only'
  ],
  [
    'adds the entries of a tenant named platform to the platform read',
    {
      platform: (inner, params) =>
        merged(inner.platform(params), inner.query({ ...params, tenantId: 'platform' }))
    },
    PLATFORM_NAMED,
    'a tenant entry is not a platform entry, whatever the tenant is called'
  ],
  [
    'answers the platform entries to a tenant named platform',
    {
      query: (inner, params) =>
        params.tenantId === 'platform' ? inner.platform(params) : inner.query(params)
    },
    PLATFORM_NAMED,
    "a tenant named like the platform reads its own entry and not the platform's"
  ],
  [
    'answers the entry of a tenant named platform twice',
    {
      query: (inner, params) =>
        params.tenantId === 'platform'
          ? merged(inner.query(params), inner.query(params))
          : inner.query(params)
    },
    PLATFORM_NAMED,
    "a tenant named like the platform reads its own entry and not the platform's"
  ],
  [
    'answers the entry of a tenant named with a comma as two tenants',
    {
      query: async (inner, params) => {
        const page = await inner.query(params)
        return params.tenantId === 'a,b'
          ? {
              ...page,
              items: page.items.flatMap((item) => [
                { ...item, tenantId: 'a' },
                { ...item, tenantId: 'b' }
              ])
            }
          : page
      }
    },
    PLATFORM_NAMED,
    "a tenant named like the platform reads its own entry and not the platform's"
  ],
  [
    'answers a short first platform page with a cursor',
    {
      platform: async (inner, params) => {
        const page = await inner.platform(params)
        return params.cursor === undefined
          ? { items: page.items.slice(0, 1), nextCursor: 'x' }
          : page
      }
    },
    PLATFORM_PAGES,
    'a full page has a cursor'
  ],
  [
    'answers a cursor for an empty platform window',
    {
      platform: async (inner, params) => {
        const page = await inner.platform(params)
        return page.items.length === 0 ? { ...page, nextCursor: 'x' } : page
      }
    },
    PLATFORM_PAGES,
    'an empty window has no item'
  ],
  [
    'never answers a platform cursor',
    {
      platform: async (inner, params) => ({ ...(await inner.platform(params)), nextCursor: null })
    },
    PLATFORM_PAGES,
    'a full page has a cursor'
  ],
  [
    'answers a platform cursor after the last page',
    {
      platform: async (inner, params) => {
        const page = await inner.platform(params)
        return params.cursor === undefined ? page : { ...page, nextCursor: 'x' }
      }
    },
    PLATFORM_PAGES,
    'the last page has no cursor'
  ],
  [
    'answers the first platform page for every cursor',
    {
      platform: async (inner, { cursor: _cursor, ...rest }) => inner.platform(rest)
    },
    PLATFORM_PAGES,
    'the pages hold every platform entry once'
  ],
  [
    'ignores the window of a platform read',
    {
      platform: (inner, params) =>
        inner.platform({ ...params, from: 0, to: Number.MAX_SAFE_INTEGER })
    },
    PLATFORM_PAGES,
    'an empty window has no item'
  ],
  [
    'takes a platform cursor it never issued',
    {
      platform: async (inner, { cursor: _cursor, ...rest }) => inner.platform(rest)
    },
    PLATFORM_CURSOR,
    'a cursor the store never issued is refused as INVALID_QUERY naming the cursor'
  ]
]

describe('the platform cases of notificationLogReaderContract', () => {
  it('should name the five cases of a reader that reads the platform', () => {
    const reference = notificationLogReaderContract(through({})).map((one) => one.name)

    expect(
      reference.filter((name) => (PLATFORM_CASE_NAMES as readonly string[]).includes(name))
    ).toEqual([...PLATFORM_CASE_NAMES])
  })

  describe('the reference repository', () => {
    for (const name of PLATFORM_CASE_NAMES) {
      it(`should ${name}`, async () => {
        await expect(caseOf({}, name)?.run()).resolves.toBeUndefined()
      })
    }
  })

  it.each(PLATFORM_CASE_NAMES)(
    'should ask nothing of a reader without listPlatformEntries: %s',
    async (name) => {
      const held = notificationLogReaderContract(() => {
        const store = new InMemoryNotificationLogRepository()
        return { writer: store, reader: { query: (params) => store.query(params) } }
      }).find((one) => one.name === name)

      await expect(held?.run()).resolves.toBeUndefined()
    }
  )

  describe.each(BROKEN)('a reader that %s', (_what, reader, name, message) => {
    it(`should fail "${name}" with "${message}"`, async () => {
      await expect(caseOf(reader, name)?.run()).rejects.toThrow(
        new Error(`INotificationLogReader contract violated: ${message}`)
      )
    })
  })

  describe('the case that no query answers a platform entry', () => {
    const without = (change: Reader): (() => NotificationLogReaderUnderTest) => {
      const make = through(change)
      return () => {
        const { writer, reader } = make()
        return { writer, reader: { query: reader.query, limits: reader.limits } }
      }
    }
    const filing = (match: (tenantId: string | null) => boolean): Reader => ({
      query: (inner, params) =>
        match(params.tenantId) ? inner.platform(params) : inner.query(params)
    })
    const READERS: Array<[string, (change: Reader) => () => NotificationLogReaderUnderTest]> = [
      ['without listPlatformEntries', without],
      ['with listPlatformEntries', through]
    ]
    const caseFor = (make: () => NotificationLogReaderUnderTest) =>
      notificationLogReaderContract(make).find((one) => one.name === PLATFORM_QUERIES)

    describe.each(READERS)('a reader %s', (_what, shaped) => {
      it('should answer no query with the platform entry when it keeps it apart', async () => {
        await expect(caseFor(shaped({}))?.run()).resolves.toBeUndefined()
      })

      it.each([
        ['every tenant', () => true],
        ['the cross-tenant read', (tenantId: string | null) => tenantId === null],
        ['a tenant named null', (tenantId: string | null) => tenantId === 'null'],
        ['a tenant named platform', (tenantId: string | null) => tenantId === 'platform']
      ])('should fail a reader that files the platform entry under %s', async (_name, match) => {
        await expect(caseFor(shaped(filing(match)))?.run()).rejects.toThrow(
          new Error(
            'INotificationLogReader contract violated: a reader answers a platform entry to a query'
          )
        )
      })
    })
  })
})
