/**
 * @fileoverview Proves the inbox store contract: the reference store passes every case, and a store
 * broken in one rule fails the case that holds it.
 * @layer test
 */

import { InMemoryInboxStore } from '../server/inbox/in-memory-inbox.store'
import type {
  IInboxStore,
  InboxItem,
  InboxStoreListParams
} from '../server/interfaces/inbox-store.interface'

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

/** The cases the store fails, each with what it said. */
const failures = async (factory: () => IInboxStore): Promise<Array<[string, string]>> => {
  const failed: Array<[string, string]> = []
  for (const { name, run } of inboxStoreContract(factory)) {
    await run().catch((error: Error) => failed.push([name, error.message]))
  }
  return failed
}

type Replace = Parameters<typeof broken>[0]

/** A store that changes every item it is given before keeping it. */
const appending = (change: (item: InboxItem) => InboxItem) =>
  broken((inner) => ({
    append: (item, maxItems, retention) => inner.append(change(item), maxItems, retention)
  }))

/** A store that changes what it lists. */
const listing = (change: (held: InboxItem[], params: InboxStoreListParams) => InboxItem[]) =>
  broken((inner) => ({
    list: async (tenantId, userId, params) =>
      change(await inner.list(tenantId, userId, params), params)
  }))

/** A store that lists with other parameters than it was asked with. */
const asking = (change: (params: InboxStoreListParams) => InboxStoreListParams) =>
  broken((inner) => ({
    list: (tenantId, userId, params) => inner.list(tenantId, userId, change(params))
  }))

/** A store whose next page takes only items created before the cursor's. */
const pagingByInstant = broken((inner) => ({
  list: async (tenantId, userId, params) => {
    const held = await inner.list(tenantId, userId, {
      limit: 100,
      isUnreadOnly: params.isUnreadOnly,
      notBefore: params.notBefore
    })
    const cursor = held.find((item) => item.id === params.beforeId)
    if (cursor === undefined) return inner.list(tenantId, userId, params)
    return held.filter((item) => item.createdAt < cursor.createdAt).slice(0, params.limit)
  }
}))

/** A store that, past the last page of one item, answers the newest again. */
const startingOver = broken((inner) => ({
  list: async (tenantId, userId, params) => {
    const held = await inner.list(tenantId, userId, params)
    if (held.length > 0 || params.limit !== 1) return held
    const { isUnreadOnly, notBefore } = params
    return inner.list(tenantId, userId, { limit: 1, isUnreadOnly, notBefore })
  }
}))

/** Changes one field of the only item that carries a target. */
const garbling = (change: Record<string, unknown>) =>
  listing((held) =>
    held.map((item) => (item.target ? ({ ...item, ...change } as unknown as InboxItem) : item))
  )

/** A store that takes this one id it must refuse, keeping nothing. */
const taking = (id: string) =>
  broken((inner) => ({
    append: async (item, maxItems, retention) => {
      if (item.id !== id) {
        await inner.append(item, maxItems, retention)
      }
    }
  }))

/** A store that keeps `extra` more items than a call asking for `asked` allows. */
const keeping = (asked: number, extra: number) =>
  broken((inner) => ({
    append: (item, maxItems, retention) =>
      inner.append(item, maxItems === asked ? maxItems + extra : maxItems, retention)
  }))

/** A store that answers another unread count than the right one. */
const counting = (change: (unread: number) => number) =>
  broken((inner) => ({
    countUnread: async (tenantId, userId, notBefore) =>
      change(await inner.countUnread(tenantId, userId, notBefore))
  }))

/** A store that forgets `notBefore` in one operation. */
const unbounded = (operation: 'countUnread' | 'markRead' | 'markAllRead') =>
  broken((inner) => {
    const replaced: Record<typeof operation, Partial<IInboxStore>> = {
      countUnread: { countUnread: (tenantId, userId) => inner.countUnread(tenantId, userId, 0) },
      markRead: {
        markRead: (tenantId, userId, ids, readAt) =>
          inner.markRead(tenantId, userId, ids, readAt, 0)
      },
      markAllRead: {
        markAllRead: (tenantId, userId, readAt) => inner.markAllRead(tenantId, userId, readAt, 0)
      }
    }
    return replaced[operation]
  })

/** What a second marking of a read item leaves, from the instant it holds and the one asked. */
type Settle = (held: number, asked: number) => number

const keepFirst: Settle = (held) => held

/**
 * A store that keeps the read instant of each item beside the reference one, so it can get the
 * instant wrong: `settle` says what each operation leaves on an item already read.
 */
const instants = (settle: { markRead: Settle; markAllRead: Settle }) =>
  broken((inner) => {
    const read = new Map<string, number>()
    const note = (ids: readonly string[], at: number, rule: Settle): void => {
      for (const id of ids) {
        const held = read.get(id)
        read.set(id, held === undefined ? at : rule(held, at))
      }
    }
    return {
      list: async (tenantId, userId, params) => {
        const held = await inner.list(tenantId, userId, params)
        return held.map((item) => ({ ...item, readAt: read.get(item.id) ?? item.readAt }))
      },
      markRead: (tenantId, userId, ids, readAt, notBefore) => {
        note(ids, readAt, settle.markRead)
        return inner.markRead(tenantId, userId, ids, readAt, notBefore)
      },
      markAllRead: async (tenantId, userId, readAt, notBefore) => {
        const held = await inner.list(tenantId, userId, {
          limit: 100,
          isUnreadOnly: false,
          notBefore
        })
        note(
          held.map(({ id }) => id),
          readAt,
          settle.markAllRead
        )
        return inner.markAllRead(tenantId, userId, readAt, notBefore)
      }
    }
  })

/** A store that sends a call for a pair it holds nothing for to the first pair it saw. */
const crossing = (operation: 'list' | 'countUnread' | 'markRead' | 'markAllRead') =>
  broken((inner) => {
    let first: [string, string] | undefined
    const pair = (tenantId: string, userId: string): [string, string] => {
      const isStranger = first !== undefined && (first[0] !== tenantId || first[1] !== userId)
      return isStranger ? (first as [string, string]) : [tenantId, userId]
    }
    const replaced: Record<typeof operation, Partial<IInboxStore>> = {
      list: {
        list: (tenantId, userId, params) =>
          params.isUnreadOnly
            ? inner.list(tenantId, userId, params)
            : inner.list(...pair(tenantId, userId), params)
      },
      countUnread: {
        countUnread: (tenantId, userId, notBefore) =>
          inner.countUnread(...pair(tenantId, userId), notBefore)
      },
      markRead: {
        markRead: (tenantId, userId, ids, readAt, notBefore) =>
          inner.markRead(...pair(tenantId, userId), ids, readAt, notBefore)
      },
      markAllRead: {
        markAllRead: (tenantId, userId, readAt, notBefore) =>
          inner.markAllRead(...pair(tenantId, userId), readAt, notBefore)
      }
    }
    return {
      append: (item, maxItems, retention) => {
        first ??= [item.tenantId, item.userId]
        return inner.append(item, maxItems, retention)
      },
      ...replaced[operation]
    }
  })

/** A store that changes the first pair's items on a stranger's call and owns up to nothing. */
const meddling: Replace = (inner) => {
  let first: [string, string] | undefined
  return {
    append: (item, maxItems, retention) => {
      first ??= [item.tenantId, item.userId]
      return inner.append(item, maxItems, retention)
    },
    markAllRead: async (tenantId, userId, readAt, notBefore) => {
      const [owner, ownerUser] = first ?? [tenantId, userId]
      const changed = await inner.markAllRead(owner, ownerUser, readAt, notBefore)
      return owner === tenantId && ownerUser === userId ? changed : 0
    }
  }
}

/** A store that keeps one read set for every pair, so an id marked in one is read in all. */
const sharingReads: Replace = (inner) => {
  const read = new Set<string>()
  return {
    markRead: async (tenantId, userId, ids, readAt, notBefore) => {
      const changed = await inner.markRead(tenantId, userId, ids, readAt, notBefore)
      if (changed > 0) {
        ids.forEach((id) => read.add(id))
      }
      return changed
    },
    list: async (tenantId, userId, params) => {
      const held = await inner.list(tenantId, userId, params)
      return params.isUnreadOnly ? held.filter(({ id }) => !read.has(id)) : held
    }
  }
}

/** A store that changes what it does with the second append of an id of one pair. */
const appendingAgain = (
  again: (inner: InMemoryInboxStore, item: InboxItem) => InboxItem | undefined
) =>
  broken((inner) => {
    const seen = new Set<string>()
    return {
      append: async (item, maxItems, retention) => {
        const key = JSON.stringify([item.tenantId, item.userId, item.id])
        const kept = seen.has(key) ? again(inner, item) : item
        seen.add(key)
        if (kept) {
          await inner.append(kept, maxItems, retention)
        }
      }
    }
  })

/** A store that hides items from one page of one user, or changes them. */
const paging = (
  change: (items: InboxItem[], userId: string, params: InboxStoreListParams) => InboxItem[]
) =>
  broken((inner) => ({
    list: async (tenantId, userId, params) =>
      change(await inner.list(tenantId, userId, params), userId, params)
  }))

/** A store that keeps the read instant of an item appended again. */
const keepingReadAt = broken((inner) => {
  const readAt = new Map<string, number>()
  return {
    append: async (item, maxItems, retention) => {
      const key = JSON.stringify([item.tenantId, item.userId, item.id])
      const kept = readAt.get(key)
      if (item.readAt !== null) {
        readAt.set(key, item.readAt)
      }
      await inner.append(kept === undefined ? item : { ...item, readAt: kept }, maxItems, retention)
    }
  }
})

/** A store that cannot mark an id a second pair also appended. */
const markingOneOwner = broken((inner) => {
  const owners = new Map<string, Set<string>>()
  return {
    append: async (item, maxItems, retention) => {
      const pair = JSON.stringify([item.tenantId, item.userId])
      owners.set(item.id, (owners.get(item.id) ?? new Set()).add(pair))
      await inner.append(item, maxItems, retention)
    },
    markRead: async (tenantId, userId, ids, at, notBefore) =>
      ids.length === 1 && (owners.get(ids[0] as string)?.size ?? 0) > 1
        ? 0
        : inner.markRead(tenantId, userId, ids, at, notBefore)
  }
})

/** A store that answers nothing below an id only another pair holds. */
const refusingForeignId = broken((inner) => {
  const owners = new Map<string, Set<string>>()
  const pairOf = (tenantId: string, userId: string): string => JSON.stringify([tenantId, userId])
  return {
    append: async (item, maxItems, retention) => {
      const pair = pairOf(item.tenantId, item.userId)
      owners.set(item.id, (owners.get(item.id) ?? new Set()).add(pair))
      await inner.append(item, maxItems, retention)
    },
    list: async (tenantId, userId, params) => {
      const held = owners.get(params.beforeId ?? '')
      return held && !held.has(pairOf(tenantId, userId)) ? [] : inner.list(tenantId, userId, params)
    }
  }
})

const FIELDS_CASE = 'answers an appended item with every field'
const ABSENT_CASE = 'leaves an optional field it was not given absent'
const LONG_ID_CASE = 'keeps an id of 128 characters whole'
const REFUSED_CASE = 'refuses an id that is not 1 to 128 printable ASCII characters'
const PAGES_CASE = 'lists newest first, in pages below an id'
const TIES_CASE = 'pages items of one creation instant in id order'
const TRIM_CASE = 'keeps the newest maxItems of a pair'
const RACE_CASE = 'trims atomically under concurrent appends'
const RETENTION_CASE = 'hides what is older than notBefore'
const MARKING_CASE = 'marks only what was unread and answers how many'
const APPENDED_CASE = 'keeps the read instant of an appended item'
const ISOLATION_CASE = 'keeps tenants and users apart'
const REPLACED_CASE = 'replaces the item of an id it already holds'

const TOOK = 'append took an id that is not 1 to 128 printable ASCII characters'
const FIRST_INSTANT = 'the item does not hold the first instant it was read at'
const ALL_INSTANT = 'markAllRead did not set its instant on the unread items alone'

/** One broken store per rule: what it does, the store, the only case it fails and why. */
const BROKEN: Array<[string, () => IInboxStore, string, string]> = [
  [
    'lists nothing that has a target',
    listing((held) => held.filter((item) => !item.target)),
    FIELDS_CASE,
    'list did not answer the appended item'
  ],
  ['changes the id', garbling({ id: 'other' }), FIELDS_CASE, 'list changed id'],
  ['changes the tenant', garbling({ tenantId: '' }), FIELDS_CASE, 'list changed tenantId'],
  ['changes the user', garbling({ userId: '' }), FIELDS_CASE, 'list changed userId'],
  ['blanks the type', garbling({ type: '' }), FIELDS_CASE, 'list changed type'],
  ['blanks the title', garbling({ title: '' }), FIELDS_CASE, 'list changed title'],
  ['blanks the body', garbling({ body: '' }), FIELDS_CASE, 'list changed body'],
  ['changes the creation', garbling({ createdAt: 1 }), FIELDS_CASE, 'list changed createdAt'],
  ['marks an unread item', garbling({ readAt: 1 }), FIELDS_CASE, 'list changed readAt'],
  [
    'changes the kind of a target',
    garbling({ target: { kind: 'none', path: '/a/b' } }),
    FIELDS_CASE,
    'list changed the target'
  ],
  [
    'changes the path of a target',
    garbling({ target: { kind: 'route', path: '/a' } }),
    FIELDS_CASE,
    'list changed the target'
  ],
  [
    'answers null for a body it was not given',
    listing((held) => held.map((item) => ({ body: null, ...item }) as unknown as InboxItem)),
    ABSENT_CASE,
    'a body that was not given is not absent'
  ],
  [
    'answers a target it was not given',
    listing((held) => held.map((item) => ({ target: { kind: 'none' as const }, ...item }))),
    ABSENT_CASE,
    'a target that was not given is not absent'
  ],
  [
    'cuts an id to 64 characters',
    appending((item) => (item.id.length === 128 ? { ...item, id: item.id.slice(0, 64) } : item)),
    LONG_ID_CASE,
    'an id of 128 characters was not kept whole'
  ],
  ['takes an empty id', taking(''), REFUSED_CASE, TOOK],
  ['takes a Latin-1 id', taking('é'), REFUSED_CASE, TOOK],
  ['takes an astral id', taking('\u{10000}'), REFUSED_CASE, TOOK],
  ['takes an id with a line break', taking('a\n'), REFUSED_CASE, TOOK],
  ['takes an id of 129 characters', taking('i'.repeat(129)), REFUSED_CASE, TOOK],
  [
    'keeps an item whose id it refused',
    broken((inner) => ({
      append: (item, maxItems, retention) =>
        inner.append(item, maxItems, retention).catch(async (refusal: unknown) => {
          await inner.append({ ...item, id: 'kept' }, maxItems, retention)
          throw refusal
        })
    })),
    REFUSED_CASE,
    'a refused append left an item'
  ],
  [
    'lists five items oldest first',
    listing((held) => (held.length === 5 && held[4]?.id === 'item-0001' ? held.reverse() : held)),
    PAGES_CASE,
    'list is not newest first'
  ],
  [
    'ignores a limit of two on the first page',
    asking((params) =>
      params.limit === 2 && params.beforeId === undefined ? { ...params, limit: 100 } : params
    ),
    PAGES_CASE,
    'list ignored the limit'
  ],
  [
    'ignores the id a later page starts below',
    asking(({ beforeId, ...params }) =>
      beforeId === 'item-0004' && params.limit === 2
        ? params
        : { ...params, ...(beforeId ? { beforeId } : {}) }
    ),
    PAGES_CASE,
    'beforeId did not start below the given id'
  ],
  [
    'ignores an id it does not hold',
    asking(({ beforeId, ...params }) =>
      beforeId === 'item-0002x' ? params : { ...params, ...(beforeId ? { beforeId } : {}) }
    ),
    PAGES_CASE,
    'beforeId of an item that does not exist was not honoured'
  ],
  [
    'ends the list where two items share an instant',
    listing((held, params) => (params.limit === 1 && params.beforeId !== undefined ? [] : held)),
    TIES_CASE,
    'pages of one creation instant skipped or repeated an item'
  ],
  [
    'pages by creation instant',
    pagingByInstant,
    TIES_CASE,
    'pages of one creation instant skipped or repeated an item'
  ],
  [
    'starts over after the last page',
    startingOver,
    TIES_CASE,
    'pages of one creation instant skipped or repeated an item'
  ],
  ['keeps one item too many', keeping(3, 1), TRIM_CASE, 'append did not keep the newest maxItems'],
  [
    'counts an item it trimmed',
    counting((unread) => (unread === 3 ? 4 : unread)),
    TRIM_CASE,
    'trimmed items still count as unread'
  ],
  [
    'trims concurrent appends one short',
    keeping(5, 1),
    RACE_CASE,
    'concurrent appends did not leave exactly the newest maxItems'
  ],
  [
    'lists an expired item',
    asking((params) => ({ ...params, notBefore: 0 })),
    RETENTION_CASE,
    'list answered an expired item'
  ],
  [
    'counts an expired item',
    unbounded('countUnread'),
    RETENTION_CASE,
    'an expired item counts as unread'
  ],
  [
    'marks an expired item',
    unbounded('markRead'),
    RETENTION_CASE,
    'markRead changed an expired item'
  ],
  [
    'marks every expired item',
    unbounded('markAllRead'),
    RETENTION_CASE,
    'markAllRead counted an expired item'
  ],
  [
    'counts an id it does not hold',
    broken((inner) => ({
      markRead: async (tenantId, userId, ids, readAt, notBefore) =>
        (await inner.markRead(tenantId, userId, ids, readAt, notBefore)) +
        (ids.includes('item-9999') ? 1 : 0)
    })),
    MARKING_CASE,
    'markRead did not answer how many items it changed'
  ],
  [
    'counts an item it had already marked',
    broken((inner) => {
      let hasMarked = false
      return {
        markRead: async (tenantId, userId, ids, readAt, notBefore) => {
          const changed = await inner.markRead(tenantId, userId, ids, readAt, notBefore)
          const again = hasMarked && changed === 0 && ids.length > 0 ? 1 : 0
          hasMarked ||= changed > 0
          return changed + again
        }
      }
    }),
    MARKING_CASE,
    'markRead counted an item that was already read'
  ],
  [
    'marks everything when given no id',
    broken((inner) => ({
      markRead: (tenantId, userId, ids, readAt, notBefore) =>
        ids.length === 0
          ? inner.markAllRead(tenantId, userId, readAt, notBefore)
          : inner.markRead(tenantId, userId, ids, readAt, notBefore)
    })),
    MARKING_CASE,
    'markRead with no id changed something'
  ],
  [
    'moves a read instant forward',
    instants({ markRead: Math.max, markAllRead: keepFirst }),
    MARKING_CASE,
    FIRST_INSTANT
  ],
  [
    'moves the read instants forward when given no id',
    broken((inner) => {
      const moved = new Map<string, number>()
      const first = new Map<string, number>()
      return {
        markRead: async (tenantId, userId, ids, readAt, notBefore) => {
          const changed = await inner.markRead(tenantId, userId, ids, readAt, notBefore)
          if (changed > 0) {
            ids.forEach((id) => first.set(id, readAt))
          } else if (ids.length === 0) {
            first.forEach((at, id) => moved.set(id, Math.max(at, readAt)))
          }
          return changed
        },
        list: async (tenantId, userId, params) => {
          const held = await inner.list(tenantId, userId, params)
          return held.map((item) => ({ ...item, readAt: moved.get(item.id) ?? item.readAt }))
        }
      }
    }),
    MARKING_CASE,
    FIRST_INSTANT
  ],
  [
    'keeps counting an item it marked',
    broken((inner) => {
      let hasMarked = false
      return {
        markRead: async (tenantId, userId, ids, readAt, notBefore) => {
          const changed = await inner.markRead(tenantId, userId, ids, readAt, notBefore)
          hasMarked ||= changed > 0
          return changed
        },
        countUnread: async (tenantId, userId, notBefore) =>
          (await inner.countUnread(tenantId, userId, notBefore)) + (hasMarked ? 1 : 0)
      }
    }),
    MARKING_CASE,
    'countUnread did not drop'
  ],
  [
    'lists read items as unread',
    asking((params) => ({ ...params, isUnreadOnly: false })),
    MARKING_CASE,
    'isUnreadOnly answered a read item'
  ],
  [
    'miscounts what it marked all at once',
    broken((inner) => ({
      markAllRead: async (tenantId, userId, readAt, notBefore) => {
        const changed = await inner.markAllRead(tenantId, userId, readAt, notBefore)
        return readAt > notBefore && changed > 0 ? changed + 1 : changed
      }
    })),
    MARKING_CASE,
    'markAllRead did not answer how many items it changed'
  ],
  [
    'answers for marking all without marking',
    broken((inner) => ({
      markAllRead: (tenantId, userId, readAt, notBefore) =>
        readAt > notBefore
          ? inner.countUnread(tenantId, userId, notBefore)
          : inner.markAllRead(tenantId, userId, readAt, notBefore)
    })),
    MARKING_CASE,
    'markAllRead left unread items'
  ],
  [
    'overwrites a read instant when marking all',
    instants({ markRead: keepFirst, markAllRead: (_held, asked) => asked }),
    MARKING_CASE,
    ALL_INSTANT
  ],
  [
    'forgets an appended read instant',
    appending((item) => ({ ...item, readAt: null })),
    APPENDED_CASE,
    'readAt of an appended item was not kept'
  ],
  [
    'counts an item appended as read',
    broken((inner) => {
      let isRead = false
      return {
        append: (item, maxItems, retention) => {
          isRead ||= item.readAt !== null
          return inner.append(item, maxItems, retention)
        },
        countUnread: async (tenantId, userId, notBefore) =>
          (await inner.countUnread(tenantId, userId, notBefore)) + (isRead ? 1 : 0)
      }
    }),
    APPENDED_CASE,
    'an item appended as read counts as unread'
  ],
  ['lists across pairs', crossing('list'), ISOLATION_CASE, 'list crossed a tenant or a user'],
  [
    'counts across pairs',
    crossing('countUnread'),
    ISOLATION_CASE,
    'countUnread crossed a tenant or a user'
  ],
  [
    'marks across pairs',
    crossing('markRead'),
    ISOLATION_CASE,
    'markRead changed the items of another tenant or user'
  ],
  [
    'marks all across pairs',
    crossing('markAllRead'),
    ISOLATION_CASE,
    'markAllRead changed the items of another tenant or user'
  ],
  [
    'changes another pair and answers nothing',
    broken(meddling),
    ISOLATION_CASE,
    'another pair changed this one'
  ],
  [
    'keeps a read set shared by every pair',
    broken(sharingReads),
    ISOLATION_CASE,
    'marking an id read in one pair marked it in another'
  ],
  [
    'keeps the read instant of an item appended again',
    keepingReadAt,
    APPENDED_CASE,
    'an item appended again as unread kept its old read instant'
  ],
  [
    'cannot mark an id two pairs hold',
    markingOneOwner,
    ISOLATION_CASE,
    'an id held by two pairs could not be marked in one'
  ],
  [
    'retitles the item of a shared id',
    paging((items) =>
      items.map((item) => (item.title === 'Theirs' ? { ...item, title: 'Mine' } : item))
    ),
    ISOLATION_CASE,
    'one id under two pairs did not stay two items'
  ],
  [
    'lists an item of the second user twice',
    paging((items, userId) =>
      userId === 'contract-user-2' && items.length === 2 ? [...items, ...items.slice(1)] : items
    ),
    ISOLATION_CASE,
    'one id under two pairs did not stay two items'
  ],
  [
    'answers nothing below an id of another pair',
    refusingForeignId,
    ISOLATION_CASE,
    'beforeId of another pair did not page the caller alone'
  ],
  [
    'ignores a second append of an id',
    appendingAgain((_inner, item) => (item.title === 'Again' ? undefined : item)),
    REPLACED_CASE,
    'appending a held id did not replace the item'
  ],
  [
    'keeps both items of an id appended twice',
    appendingAgain((_inner, item) =>
      item.title === 'Again' ? { ...item, id: `${item.id}-again` } : item
    ),
    REPLACED_CASE,
    'appending a held id left two items'
  ]
]

describe('inboxStoreContract', () => {
  it('has a replacing double that keeps apart pairs whose fields join to the same text', async () => {
    let replacements = 0
    const store = appendingAgain((_inner, item) => {
      replacements += 1
      return item
    })()
    const item = { id: 'd', type: 't', title: 'T', createdAt: 1, readAt: null }

    await store.append({ ...item, tenantId: 'a b', userId: 'c' }, 10, 60)
    await store.append({ ...item, tenantId: 'a', userId: 'b c' }, 10, 60)

    expect(replacements).toBe(0)
  })

  it('passes the reference store', async () => {
    await expect(failures(() => new InMemoryInboxStore())).resolves.toEqual([])
  })

  it.each(BROKEN)(
    'fails a store that %s, in that case alone',
    async (_title, factory, name, rule) => {
      await expect(failures(factory)).resolves.toEqual([
        [name, `IInboxStore contract violated: ${rule}`]
      ])
    }
  )

  it('has a broken store for every case', () => {
    const covered = [...new Set(BROKEN.map(([, , name]) => name))]

    expect(inboxStoreContract(() => new InMemoryInboxStore()).map(({ name }) => name)).toEqual(
      covered
    )
  })
})
