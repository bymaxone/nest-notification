/**
 * @fileoverview Proves the device store contract: the reference store passes every case, and a
 * store broken in one rule fails the case that holds it.
 * @layer test
 */

import { InMemoryPushDeviceStore } from '../server/push/in-memory-push-device.store'
import type { IPushDeviceStore, PushDevice } from '../server/interfaces/push-device-store.interface'

import {
  broken,
  failures,
  listing,
  listingAfterRemoval,
  inPair,
  refreshed,
  movesAt,
  answering,
  overcounting,
  claiming,
  removingMany,
  counting
} from './__tests__/broken-push-device-stores'
import { pushDeviceStoreContract } from './push-device-store-contract'

const STORED = 'answers a device as it was stored, with and without a label'
const REFRESH = 'refreshes a token its user already holds and keeps when it was registered'
const MOVE = 'moves a token to the user who registers it, as a new registration'
const TENANTS = 'keeps one token of two tenants apart'
const EVICT = 'removes the oldest seen device of a user past the bound'
const GIVEN = 'keeps the device it was given even when it is the oldest'
const RACE = 'holds the bound when registrations race'
const TAKEN = 'holds the bound of the user a token moves to'
const REMOVE = 'removes a token only for the user who holds it'
const MANY = 'removes many tokens of one tenant whoever holds them'
const COUNTS = 'counts the devices of a user, of a tenant and of all tenants'
const WRITE = 'refuses a write it could not read back, and writes nothing'
const BATCH = 'takes at most 500 tokens in one removeMany'
const SEPARATOR = 'keeps apart ids that share a separator'

const INSTANTS = 'instants must be kept'
const IDS = 'ids must be kept'
const SHAPE = 'label and platform must be kept'

/** The registration of `a` in another tenant, one millisecond after the first device. */
const isSecondTenant = (first: PushDevice, device: PushDevice): boolean =>
  device.token === 'a' &&
  device.tenantId !== first.tenantId &&
  device.lastSeenAt - first.lastSeenAt === 1

/** One broken store per rule: what it does, the store, the only case it fails and why. */
const BROKEN: Array<[string, () => IPushDeviceStore, string, string]> = [
  [
    'calls a first registration not new',
    answering((d) => d.label === 'Phone' && d.platform === 'ios', false),
    STORED,
    'a token not held before must be new'
  ],
  [
    'lists a device twice beside another',
    listing((held) =>
      held.some((d) => d.label === 'Phone') && held.some((d) => d.platform === 'web')
        ? [...held, held[0] as PushDevice]
        : held
    ),
    STORED,
    'both devices must be listed'
  ],
  ['changes a label', inPair('a', { label: 'x' }), STORED, SHAPE],
  ['changes a platform', inPair('a', { platform: 'android' }), STORED, SHAPE],
  ['changes the tenant', inPair('a', { tenantId: 'x' }), STORED, IDS],
  ['changes the user', inPair('a', { userId: 'x' }), STORED, IDS],
  ['changes the registration', inPair('a', { registeredAt: 1 }), STORED, INSTANTS],
  ['changes the last instant', inPair('a', { lastSeenAt: 1 }), STORED, INSTANTS],
  [
    'answers null for an absent label',
    inPair('b', { label: null }),
    STORED,
    'an absent label must stay absent'
  ],
  [
    'changes the platform of the second device',
    inPair('b', { platform: 'android' }),
    STORED,
    'each device keeps its own platform'
  ],
  [
    'calls a refresh new',
    answering((d) => d.platform === 'android', true),
    REFRESH,
    'a token the user holds must not be new'
  ],
  ['keeps two of a refreshed token', refreshed((d) => [d, d]), REFRESH, 'one token is one device'],
  [
    'resets registeredAt on a refresh',
    refreshed((d) => [{ ...d, registeredAt: d.lastSeenAt }]),
    REFRESH,
    'registeredAt must be kept'
  ],
  [
    'keeps lastSeenAt on a refresh',
    refreshed((d) => [{ ...d, lastSeenAt: d.registeredAt }]),
    REFRESH,
    'lastSeenAt must move'
  ],
  [
    'keeps the platform on a refresh',
    refreshed((d) => [{ ...d, platform: 'ios' }]),
    REFRESH,
    'the platform must be refreshed'
  ],
  [
    'keeps the label on a refresh',
    broken((inner) => {
      let label: string | undefined
      return {
        upsert: (device, max) => {
          if (device.label) label = device.label
          return inner.upsert(device, max)
        },
        listByUser: async (tenantId, userId) => {
          const held = await inner.listByUser(tenantId, userId)
          return held.map((d) =>
            label && d.platform === 'android' && d.label === undefined ? { ...d, label } : d
          )
        }
      }
    }),
    REFRESH,
    'a label that is no longer given must go'
  ],
  [
    'calls a moved token not new',
    broken((inner) => {
      const isLate = movesAt(5)
      return {
        upsert: async (device, max) => {
          const isMove = isLate(device)
          const answer = await inner.upsert(device, max)
          return isMove ? { isNew: false } : answer
        }
      }
    }),
    MOVE,
    'a token taken from another user must be new'
  ],
  [
    'lists a moved token for its old user too',
    broken((inner) => {
      const isLate = movesAt(5)
      let old: PushDevice | undefined
      return {
        upsert: async (device, max) => {
          if (isLate(device)) old = device
          return inner.upsert(device, max)
        },
        listByUser: async (tenantId, userId) => {
          const held = await inner.listByUser(tenantId, userId)
          const isOld = old !== undefined && held.length === 0
          return isOld ? [{ ...(old as PushDevice), userId }] : held
        }
      }
    }),
    MOVE,
    'the old user loses it'
  ],
  [
    'keeps counting a moved token for its old user',
    broken((inner) => {
      const isLate = movesAt(5)
      let hasMoved = false
      return {
        upsert: (device, max) => {
          hasMoved ||= isLate(device)
          return inner.upsert(device, max)
        },
        countByUser: async (tenantId, userId) => {
          const counted = await inner.countByUser(tenantId, userId)
          return hasMoved && counted === 0 ? 1 : counted
        }
      }
    }),
    MOVE,
    'and its count'
  ],
  [
    'keeps registeredAt when a token moves',
    broken((inner) => {
      const isLate = movesAt(5)
      let movedAt: number | undefined
      return {
        upsert: (device, max) => {
          if (isLate(device)) movedAt = device.lastSeenAt
          return inner.upsert(device, max)
        },
        listByUser: async (tenantId, userId) =>
          (await inner.listByUser(tenantId, userId)).map((d) =>
            d.lastSeenAt === movedAt ? { ...d, registeredAt: d.registeredAt - 5 } : d
          )
      }
    }),
    MOVE,
    'registeredAt must start again'
  ],
  [
    'stores a moved token twice',
    broken((inner) => {
      const isLate = movesAt(5)
      let hasMoved = false
      return {
        upsert: (device, max) => {
          hasMoved ||= isLate(device)
          return inner.upsert(device, max)
        },
        countByTenant: async (tenantId) =>
          (await inner.countByTenant(tenantId)) + (hasMoved ? 1 : 0)
      }
    }),
    MOVE,
    'a token is stored once'
  ],
  [
    'drops a token of the first tenant when a second registers it',
    broken((inner) => {
      let first: PushDevice | undefined
      return {
        upsert: async (device, max) => {
          first ??= device
          const answer = await inner.upsert(device, max)
          if (isSecondTenant(first, device)) await inner.removeMany(first.tenantId, ['a'])
          return answer
        }
      }
    }),
    TENANTS,
    'the first tenant keeps it'
  ],
  [
    'does not store a token a second tenant registers',
    broken((inner) => {
      let first: PushDevice | undefined
      return {
        upsert: async (device, max) => {
          first ??= device
          return isSecondTenant(first, device) ? { isNew: true } : inner.upsert(device, max)
        }
      }
    }),
    TENANTS,
    'the second holds its own'
  ],
  [
    'does not say it removed a token two tenants hold',
    broken((inner) => {
      const tenants = new Set<string>()
      return {
        upsert: (device, max) => {
          if (device.token === 'a') tenants.add(device.tenantId)
          return inner.upsert(device, max)
        },
        remove: async (tenantId, userId, token) =>
          (await inner.remove(tenantId, userId, token)) && tenants.size < 2
      }
    }),
    TENANTS,
    'it can be removed'
  ],
  [
    'removes a token from every tenant',
    broken((inner) => {
      const tenants = new Set<string>()
      return {
        upsert: (device, max) => {
          if (device.token === 'a') tenants.add(device.tenantId)
          return inner.upsert(device, max)
        },
        remove: async (tenantId, userId, token) => {
          const isRemoved = await inner.remove(tenantId, userId, token)
          if (isRemoved && tenants.size > 1) {
            for (const tenant of tenants) await inner.removeMany(tenant, [token])
          }
          return isRemoved
        }
      }
    }),
    TENANTS,
    'only in its tenant'
  ],
  [
    'evicts on a refresh at the bound',
    broken((inner) => ({
      upsert: async (device, max) => {
        const answer = await inner.upsert(device, max)
        if (!answer.isNew && max === 3) await inner.removeMany(device.tenantId, ['b'])
        return answer
      }
    })),
    EVICT,
    'a refresh at the bound evicts nothing'
  ],
  [
    'lists an evicted device',
    listing((held) =>
      held.some((d) => d.token === 'd')
        ? [...held, { ...(held[0] as PushDevice), token: 'b' }]
        : held
    ),
    EVICT,
    'b was oldest'
  ],
  [
    'counts an evicted device',
    overcounting((d) => d.token === 'd'),
    EVICT,
    'an evicted device is gone'
  ],
  [
    'ignores a bound that was lowered',
    broken((inner) => ({
      upsert: (device, max) => inner.upsert(device, device.token === 'e' ? 3 : max)
    })),
    EVICT,
    'a lower bound holds'
  ],
  [
    'evicts devices of other users',
    broken((inner) => {
      let first: string | undefined
      let isLast = false
      return {
        upsert: (device, max) => {
          first ??= device.userId
          isLast ||= device.token === 'e'
          return inner.upsert(device, max)
        },
        listByUser: async (tenantId, userId) =>
          isLast && userId !== first ? [] : inner.listByUser(tenantId, userId)
      }
    }),
    EVICT,
    'only its user'
  ],
  [
    'evicts the device it was given',
    broken((inner) => ({
      upsert: async (device, max) => {
        const answer = await inner.upsert(device, max)
        if (device.token === 'c' && max === 2) {
          await inner.removeMany(device.tenantId, ['c', 'b'])
          await inner.upsert({ ...device, token: 'a' }, max)
          await inner.upsert({ ...device, token: 'b' }, max)
        }
        return answer
      }
    })),
    GIVEN,
    'a was evicted'
  ],
  [
    'evicts before a user is at the bound',
    broken((inner) => ({
      upsert: async (device, max) => {
        const answer = await inner.upsert(device, max)
        if (device.token === 'b' && max === 2) await inner.removeMany(device.tenantId, ['a'])
        return answer
      }
    })),
    GIVEN,
    'a user holds up to the bound'
  ],
  [
    'evicts only for a registration that does not race another',
    broken((inner) => {
      let running = 0
      return {
        upsert: async (device, max) => {
          const isRaced = running++ > 0
          await null
          try {
            return await inner.upsert(device, isRaced ? 100 : max)
          } finally {
            running -= 1
          }
        }
      }
    }),
    RACE,
    'never past the bound'
  ],
  [
    'counts past the bound after a race',
    broken((inner) => ({
      countByUser: async (tenantId, userId) => {
        const counted = await inner.countByUser(tenantId, userId)
        const held = await inner.listByUser(tenantId, userId)
        return held.some((d) => d.token.startsWith('t')) ? counted + 1 : counted
      }
    })),
    RACE,
    'never past the bound'
  ],
  [
    'leaves a raced token behind',
    overcounting((d) => d.token === 't0'),
    RACE,
    'nothing is left behind'
  ],
  [
    'keeps the device of the user a token moves to past the bound',
    broken((inner) => {
      const isTaken = movesAt(2)
      let hasTaken = false
      return {
        upsert: (device, max) => {
          hasTaken ||= isTaken(device)
          return inner.upsert(device, max)
        },
        listByUser: async (tenantId, userId) => {
          const held = await inner.listByUser(tenantId, userId)
          return hasTaken ? [...held, { ...(held[0] as PushDevice), token: 'b' }] : held
        }
      }
    }),
    TAKEN,
    'b was evicted'
  ],
  [
    'counts a token left after a move',
    overcounting((d, max) => d.token === 'b' && max === 1),
    TAKEN,
    'one token is left'
  ],
  [
    'removes for another user',
    claiming((_tenantId, userId, holder) => holder !== undefined && userId !== holder),
    REMOVE,
    'not of another user'
  ],
  [
    'removes any token for a user who holds one',
    broken((inner) => ({
      remove: async (tenantId, userId, token) => {
        if ((await inner.countByUser(tenantId, userId)) === 0) return false
        return (await inner.removeMany(tenantId, [token])) === 1
      }
    })),
    REMOVE,
    'not of another user'
  ],
  [
    'removes a token without looking at the tenant',
    broken((inner) => {
      const tenants = new Set<string>()
      return {
        upsert: (device, max) => {
          tenants.add(device.tenantId)
          return inner.upsert(device, max)
        },
        remove: async (tenantId, userId, token) => {
          for (const tenant of [tenantId, ...tenants]) {
            if (await inner.remove(tenant, userId, token)) return true
          }
          return false
        }
      }
    }),
    REMOVE,
    'not of another tenant'
  ],
  [
    'removes in a tenant it holds nothing for',
    claiming((_tenantId, _userId, holder) => holder === undefined),
    REMOVE,
    'not of another tenant'
  ],
  [
    'drops a token a stranger asked to remove',
    broken((inner) => ({
      remove: async (tenantId, userId, token) => {
        const isRemoved = await inner.remove(tenantId, userId, token)
        if (!isRemoved) await inner.removeMany(tenantId, [token])
        return isRemoved
      }
    })),
    REMOVE,
    'it is still there'
  ],
  [
    'does not say it removed after refusing',
    broken((inner) => {
      let hasRefused = false
      return {
        remove: async (tenantId, userId, token) => {
          const isRemoved = await inner.remove(tenantId, userId, token)
          const answer = isRemoved && !hasRefused
          hasRefused ||= !isRemoved
          return answer
        }
      }
    }),
    REMOVE,
    'its user removes it'
  ],
  [
    'removes any token for a user who holds none',
    broken((inner) => ({
      remove: async (tenantId, userId, token) =>
        (await inner.countByUser(tenantId, userId)) === 0
          ? (await inner.removeMany(tenantId, [token])) === 1
          : inner.remove(tenantId, userId, token)
    })),
    REMOVE,
    'not for a user holding none'
  ],
  [
    'removes only the sole device of a user',
    broken((inner) => ({
      remove: async (tenantId, userId, token) =>
        (await inner.countByUser(tenantId, userId)) === 1 && inner.remove(tenantId, userId, token)
    })),
    REMOVE,
    'its user removes it'
  ],
  [
    'stops listing the other devices of the user who removed one',
    listingAfterRemoval((held, isRemover) => (isRemover ? [] : held)),
    REMOVE,
    'its user keeps the rest'
  ],
  [
    'stops listing the devices of another user after a removal',
    listingAfterRemoval((held, isRemover) => (isRemover ? held : [])),
    REMOVE,
    'another user keeps theirs'
  ],
  [
    'says it removed a token twice',
    broken((inner) => {
      const removed = new Set<string>()
      return {
        remove: async (tenantId, userId, token) => {
          const key = JSON.stringify([tenantId, userId, token])
          const isRemoved = await inner.remove(tenantId, userId, token)
          const wasRemoved = removed.has(key)
          if (isRemoved) removed.add(key)
          return isRemoved || wasRemoved
        }
      }
    }),
    REMOVE,
    'once'
  ],
  [
    'counts a removed token',
    broken((inner) => {
      const removed = new Set<string>()
      return {
        remove: async (tenantId, userId, token) => {
          const isRemoved = await inner.remove(tenantId, userId, token)
          if (isRemoved) removed.add(tenantId)
          return isRemoved
        },
        countByTenant: async (tenantId) => {
          const counted = await inner.countByTenant(tenantId)
          return counted + (removed.has(tenantId) ? 1 : 0)
        }
      }
    }),
    REMOVE,
    'and it is gone'
  ],
  [
    'counts the tokens it was given',
    removingMany(async (inner, tenantId, tokens) => {
      await inner.removeMany(tenantId, tokens)
      return tokens.length
    }),
    MANY,
    'it must count the tokens that were there'
  ],
  [
    'counts a token given twice twice',
    removingMany(async (inner, tenantId, tokens) => {
      const removed = await inner.removeMany(tenantId, tokens)
      return removed + tokens.length - new Set(tokens).size
    }),
    MANY,
    'it must count the tokens that were there'
  ],
  [
    'removes only the tokens of the first user it saw',
    broken((inner) => {
      let first: string | undefined
      return {
        upsert: (device, max) => {
          first ??= device.userId
          return inner.upsert(device, max)
        },
        removeMany: async (tenantId, tokens) => {
          if (tokens.length > 500) return inner.removeMany(tenantId, tokens)
          let removed = 0
          for (const token of tokens) {
            if (await inner.remove(tenantId, first as string, token)) removed += 1
          }
          return removed
        }
      }
    }),
    MANY,
    'it must count the tokens that were there'
  ],
  [
    'removes a token it was not given',
    removingMany(async (inner, tenantId, tokens) => {
      const removed = await inner.removeMany(tenantId, tokens)
      if (tokens.length > 0) await inner.removeMany(tenantId, ['c'])
      return removed
    }),
    MANY,
    'the rest stays'
  ],
  [
    'counts a removed token for its user',
    broken((inner) => {
      let gone: string | undefined
      return {
        removeMany: async (tenantId, tokens) => {
          gone = tenantId
          return inner.removeMany(tenantId, tokens)
        },
        countByUser: async (tenantId, userId) => {
          const counted = await inner.countByUser(tenantId, userId)
          return tenantId === gone && counted === 0 ? 1 : counted
        }
      }
    }),
    MANY,
    'for any user'
  ],
  [
    'removes from other tenants too',
    removingMany(async (inner, tenantId, tokens, tenants) => {
      const removed = await inner.removeMany(tenantId, tokens)
      for (const other of tenants.filter((t) => t !== tenantId)) {
        await inner.removeMany(other, tokens)
      }
      return removed
    }),
    MANY,
    'in one tenant only'
  ],
  [
    'counts one for no token',
    removingMany(async (inner, tenantId, tokens) =>
      tokens.length === 0 ? 1 : inner.removeMany(tenantId, tokens)
    ),
    MANY,
    'none is none'
  ],
  [
    'counts one too many for a user',
    counting((inner, isOn) => ({
      countByUser: async (tenantId, userId) =>
        (await inner.countByUser(tenantId, userId)) + (isOn() ? 1 : 0)
    })),
    COUNTS,
    'of the user'
  ],
  [
    'lists nothing for a user beside a second tenant',
    counting((inner, isOn) => ({
      listByUser: async (tenantId, userId) => {
        const held = await inner.listByUser(tenantId, userId)
        return isOn() && held[0]?.token === 'a' ? [] : held
      }
    })),
    COUNTS,
    'of the user'
  ],
  [
    'lists nothing for the other user beside a second tenant',
    counting((inner, isOn) => ({
      listByUser: async (tenantId, userId) => {
        const held = await inner.listByUser(tenantId, userId)
        return isOn() && held[0]?.token === 'b' ? [] : held
      }
    })),
    COUNTS,
    'of the tenant'
  ],
  [
    'counts one too many for a tenant',
    counting((inner, isOn) => ({
      countByTenant: async (tenantId) => (await inner.countByTenant(tenantId)) + (isOn() ? 1 : 0)
    })),
    COUNTS,
    'of the tenant'
  ],
  ['counts nothing in all', broken(() => ({ countAll: async () => 0 })), COUNTS, 'of every tenant'],
  [
    'counts a device for a tenant it does not know',
    counting((inner, isOn) => ({
      countByTenant: async (tenantId) => {
        const counted = await inner.countByTenant(tenantId)
        return isOn() && counted === 0 ? 1 : counted
      }
    })),
    COUNTS,
    'an unknown tenant has none'
  ],
  [
    'accepts a write it should refuse',
    broken((inner) => ({
      upsert: async (device, max) => {
        try {
          return await inner.upsert(device, max)
        } catch {
          return { isNew: true }
        }
      }
    })),
    WRITE,
    'a token over 256 characters'
  ],
  [
    'accepts more than 500 tokens in one removeMany',
    broken((inner) => ({
      removeMany: async (tenantId, tokens) => {
        let removed = 0
        for (let at = 0; at < tokens.length; at += 500) {
          removed += await inner.removeMany(tenantId, tokens.slice(at, at + 500))
        }
        return removed
      }
    })),
    BATCH,
    '501 tokens were accepted'
  ],
  [
    'mixes up a tenant id that holds a separator',
    listing((held) => (held[0]?.tenantId.endsWith(':a') ? [] : held)),
    SEPARATOR,
    'the first pair'
  ],
  [
    'mixes up a user id that holds a separator',
    listing((held, userId) => (userId === 'a:b' ? [] : held)),
    SEPARATOR,
    'the second pair'
  ]
]

describe('pushDeviceStoreContract', () => {
  // The reference store is the baseline every broken store is measured against.
  it('should pass the in-memory store', async () => {
    await expect(failures(() => new InMemoryPushDeviceStore())).resolves.toEqual([])
  })

  // The port promises no order: a store that lists the other way round passes.
  it('should pass a store that lists in another order', async () => {
    const reversed = listing((held) => [...held].reverse())

    await expect(failures(reversed)).resolves.toEqual([])
  })

  // Each defect is caught by the case that states its rule, and by the rule's own message.
  it.each(BROKEN)('should fail a store that %s', async (_title, factory, name, rule) => {
    await expect(failures(factory)).resolves.toEqual([
      [name, `IPushDeviceStore contract violated: ${rule}`]
    ])
  })

  // A case nothing breaks would be a case nothing proves.
  it('should have a broken store for every case', () => {
    const cases = pushDeviceStoreContract(() => new InMemoryPushDeviceStore())

    expect(cases.map(({ name }) => name)).toEqual([...new Set(BROKEN.map(([, , name]) => name))])
  })
})
