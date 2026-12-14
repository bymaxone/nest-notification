/**
 * @fileoverview Proves the inbox store contract: the reference store passes every case, and a store
 * broken in one rule fails the case that holds it.
 * @layer test
 */

import { InMemoryInboxStore } from '../server/inbox/in-memory-inbox.store'
import type { IInboxStore, InboxItem } from '../server/interfaces/inbox-store.interface'

import { inboxStoreContract } from './inbox-store-contract'

/** The reference store with operations replaced. */
const broken = (
  replace: (inner: InMemoryInboxStore) => Partial<IInboxStore>
): (() => IInboxStore) => {
  return () => {
    const inner = new InMemoryInboxStore()
    return {
      name: 'broken',
      append: (item, maxItems, retention) => inner.append(item, maxItems, retention),
      list: (tenantId, userId, params) => inner.list(tenantId, userId, params),
      countUnread: (tenantId, userId, notBefore) => inner.countUnread(tenantId, userId, notBefore),
      markRead: (tenantId, userId, ids, readAt, notBefore) =>
        inner.markRead(tenantId, userId, ids, readAt, notBefore),
      markAllRead: (tenantId, userId, readAt, notBefore) =>
        inner.markAllRead(tenantId, userId, readAt, notBefore),
      ...replace(inner)
    }
  }
}

/** The names of the cases the store fails. */
const failures = async (factory: () => IInboxStore): Promise<string[]> => {
  const failed: string[] = []
  for (const { name, run } of inboxStoreContract(factory)) {
    await run().catch(() => failed.push(name))
  }
  return failed
}

/** A store that changes every item it is given before keeping it. */
const appending = (change: (item: InboxItem) => InboxItem) =>
  broken((inner) => ({
    append: (item, maxItems, retention) => inner.append(change(item), maxItems, retention)
  }))

const BROKEN: Array<[string, () => IInboxStore, string]> = [
  [
    'drops the body',
    appending(({ body: _body, ...rest }) => rest),
    'answers an appended item with every field'
  ],
  [
    'answers null for a field it was not given',
    broken((inner) => ({
      list: async (tenantId, userId, params) => {
        const held = await inner.list(tenantId, userId, params)
        return held.map((item) => ({ body: null, ...item }) as unknown as InboxItem)
      }
    })),
    'leaves an optional field it was not given absent'
  ],
  [
    'answers a target it was not given',
    broken((inner) => ({
      list: async (tenantId, userId, params) => {
        const held = await inner.list(tenantId, userId, params)
        return held.map((item) => ({ target: { kind: 'none' as const }, ...item }))
      }
    })),
    'leaves an optional field it was not given absent'
  ],
  [
    'cuts an id to 64 characters',
    appending((item) => ({ ...item, id: item.id.slice(0, 64) })),
    'keeps an id of 128 characters whole'
  ],
  [
    'takes an id it must refuse',
    broken((inner) => ({
      append: (item, maxItems, retention) =>
        inner.append(item, maxItems, retention).catch(() => undefined)
    })),
    'refuses an id that is not 1 to 128 printable ASCII characters'
  ],
  [
    'keeps an item whose id it refused',
    broken((inner) => ({
      append: (item, maxItems, retention) =>
        inner.append(item, maxItems, retention).catch(async (refusal: unknown) => {
          await inner.append({ ...item, id: 'kept' }, maxItems, retention)
          throw refusal
        })
    })),
    'refuses an id that is not 1 to 128 printable ASCII characters'
  ],
  [
    'ignores beforeId',
    broken((inner) => ({
      list: (tenantId, userId, { beforeId: _before, ...params }) =>
        inner.list(tenantId, userId, params)
    })),
    'lists newest first, in pages below an id'
  ],
  [
    'keeps every item',
    broken((inner) => ({
      append: (item, _maxItems, retention) => inner.append(item, 1000, retention)
    })),
    'keeps the newest maxItems of a pair'
  ],
  [
    'trims one item too few',
    broken((inner) => ({
      append: (item, maxItems, retention) => inner.append(item, maxItems + 1, retention)
    })),
    'trims atomically under concurrent appends'
  ],
  [
    'ignores notBefore',
    broken((inner) => ({
      list: (tenantId, userId, params) => inner.list(tenantId, userId, { ...params, notBefore: 0 })
    })),
    'hides what is older than notBefore'
  ],
  [
    'counts the ids it was given',
    broken((inner) => ({
      markRead: async (tenantId, userId, ids, readAt, notBefore) => {
        await inner.markRead(tenantId, userId, ids, readAt, notBefore)
        return ids.length
      }
    })),
    'marks only what was unread and answers how many'
  ],
  [
    'forgets an appended read instant',
    appending((item) => ({ ...item, readAt: null })),
    'keeps the read instant of an appended item'
  ],
  [
    'answers one tenant for every tenant',
    broken((inner) => {
      let first: string | undefined
      return {
        append: (item, maxItems, retention) => {
          first ??= item.tenantId
          return inner.append(item, maxItems, retention)
        },
        list: (tenantId, userId, params) => inner.list(first ?? tenantId, userId, params)
      }
    }),
    'keeps tenants and users apart'
  ]
]

describe('inboxStoreContract', () => {
  it('passes the reference store', async () => {
    await expect(failures(() => new InMemoryInboxStore())).resolves.toEqual([])
  })

  it.each(BROKEN)('fails a store that %s', async (_title, factory, name) => {
    await expect(failures(factory)).resolves.toContain(name)
  })

  it('has a broken store for every case', () => {
    const covered = [...new Set(BROKEN.map(([, , name]) => name))]

    expect(inboxStoreContract(() => new InMemoryInboxStore()).map(({ name }) => name)).toEqual(
      covered
    )
  })

  it('names the rule a store broke', async () => {
    const [roundTrip] = inboxStoreContract(appending(({ body: _body, ...rest }) => rest))

    await expect(roundTrip?.run()).rejects.toThrow(
      'IInboxStore contract violated: list changed body'
    )
  })
})
