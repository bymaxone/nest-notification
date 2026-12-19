/**
 * @fileoverview The device stores broken in the write rules: what the contract's write and batch
 * cases must catch, one broken store per check.
 * @layer test
 */

import type {
  IPushDeviceStore,
  PushDevice,
  PushDeviceUpsert
} from '../../server/interfaces/push-device-store.interface'
import { broken } from './broken-push-device-stores'

const WRITE = 'refuses a write it could not read back, and writes nothing'
const BATCH = 'takes at most 500 tokens in one removeMany'
const OWNER = 'leaves one owner of a token two users register at once'
const TOKEN = 'refuses a token that is not well-formed text, writes nothing and does not name it'

const UNPAIRED = /\p{Cs}/u
const CONTROL = /\p{Cc}/u

/** A device whose token a store must refuse: an unpaired surrogate or a control character. */
const isIllFormed = (device: PushDevice): boolean =>
  UNPAIRED.test(device.token) || CONTROL.test(device.token)

/**
 * A store that checks and then acts: while a registration of a token is under way, one by another
 * user leaves the first user listing a token the second now owns, or removes it for both.
 */
const racing = (settle: 'keeps both' | 'drops both'): (() => IPushDeviceStore) =>
  broken((inner) => {
    const pending = new Map<string, PushDevice[]>()
    const ghosts = new Map<string, PushDevice[]>()
    const owner = (device: PushDevice): string => JSON.stringify([device.tenantId, device.userId])
    return {
      upsert: async (device, max): Promise<PushDeviceUpsert> => {
        const rivals = (pending.get(device.token) ?? []).filter((r) => r.userId !== device.userId)
        for (const rival of rivals) {
          ghosts.set(owner(rival), [...(ghosts.get(owner(rival)) ?? []), rival])
        }
        pending.set(device.token, [...(pending.get(device.token) ?? []), device])
        const answer = await inner.upsert(device, max)
        pending.set(
          device.token,
          (pending.get(device.token) ?? []).filter((held) => held !== device)
        )
        if (settle === 'drops both' && rivals.length > 0) {
          await inner.removeMany(device.tenantId, [device.token])
        }
        return answer
      },
      listByUser: async (tenantId, userId): Promise<PushDevice[]> => {
        const held = await inner.listByUser(tenantId, userId)
        const kept = ghosts.get(JSON.stringify([tenantId, userId])) ?? []
        return settle === 'keeps both'
          ? [...held, ...kept.filter((k) => !held.some((h) => h.token === k.token))]
          : held
      }
    }
  })

const RACED = /^r\d+$/u

/** A store whose answer about the tokens two users register at once is wrong in one place. */
const settled = (only: 'listing' | 'tenant count' | 'user count'): (() => IPushDeviceStore) =>
  broken((inner) => {
    let hasRaced = false
    return {
      upsert: (device, max): Promise<PushDeviceUpsert> => {
        hasRaced ||= RACED.test(device.token)
        return inner.upsert(device, max)
      },
      listByUser: async (tenantId, userId): Promise<PushDevice[]> => {
        const held = await inner.listByUser(tenantId, userId)
        return only === 'listing' && hasRaced ? [...held, ...held] : held
      },
      countByTenant: async (tenantId): Promise<number> =>
        (await inner.countByTenant(tenantId)) + (only === 'tenant count' && hasRaced ? 1 : 0),
      countByUser: async (tenantId, userId): Promise<number> =>
        (await inner.countByUser(tenantId, userId)) + (only === 'user count' && hasRaced ? 1 : 0)
    }
  })

/** The characters the contract offers as ill-formed: a store may let exactly one of them through. */
const ILL_FORMED_CODES = [0xd800, 0xdc00, 0, 7, 0x1f, 0x7f, 0x85]

/** One broken store per write rule: what it does, the store, the only case it fails and why. */
export const WRITE_CASES: Array<[string, () => IPushDeviceStore, string, string]> = [
  [
    'accepts a token over 256 characters',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> => {
        try {
          return await inner.upsert(device, max)
        } catch (error) {
          if (device.token.length > 256) {
            return { isNew: true }
          }
          throw error
        }
      }
    })),
    WRITE,
    'a token over 256 characters'
  ],
  [
    'accepts a registeredAt that is not finite',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> =>
        !Number.isFinite(device.registeredAt) ? { isNew: true } : inner.upsert(device, max)
    })),
    WRITE,
    'a registeredAt that is not finite'
  ],
  [
    'accepts a lastSeenAt that is not finite',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> =>
        !Number.isFinite(device.lastSeenAt) ? { isNew: true } : inner.upsert(device, max)
    })),
    WRITE,
    'a lastSeenAt not finite'
  ],
  [
    'accepts a label over 64 characters',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> =>
        (device.label?.length ?? 0) > 64 ? { isNew: true } : inner.upsert(device, max)
    })),
    WRITE,
    'a label over 64 characters'
  ],
  [
    'accepts a bound of 0',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> =>
        max === 0 ? { isNew: true } : inner.upsert(device, max)
    })),
    WRITE,
    'a bound of 0'
  ],
  [
    'writes a device it refuses',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> => {
        if (device.token.length > 256) {
          await inner.upsert({ ...device, token: 'leaked' }, max)
          throw new Error('refused')
        }
        return inner.upsert(device, max)
      }
    })),
    WRITE,
    'it wrote something'
  ],
  [
    'refuses a valid write',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> => {
        if (device.token.length === 16) {
          throw new Error('refused')
        }
        return inner.upsert(device, max)
      }
    })),
    WRITE,
    'a valid write was refused'
  ],
  [
    'drops a token of 256 characters',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> =>
        device.token.length === 256 ? { isNew: true } : inner.upsert(device, max)
    })),
    WRITE,
    'the longest token'
  ],
  [
    'drops a label of 64 characters',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> =>
        device.label?.length === 64 ? { isNew: true } : inner.upsert(device, max)
    })),
    WRITE,
    'the longest token'
  ],
  [
    'accepts more than 500 tokens in one removeMany',
    broken((inner) => ({
      removeMany: async (tenantId, tokens): Promise<number> => {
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
    'accepts more than 500 tokens in one removeMany unless one is empty',
    broken((inner) => ({
      removeMany: async (tenantId, tokens): Promise<number> => {
        if (tokens.includes('')) return inner.removeMany(tenantId, tokens)
        let removed = 0
        for (let at = 0; at < tokens.length; at += 500) {
          removed += await inner.removeMany(tenantId, tokens.slice(at, at + 500))
        }
        return removed
      }
    })),
    BATCH,
    '501 tokens were accepted'
  ]
]

/** One broken store per rule of the token cases: what it does, the store, the case and why. */
export const TOKEN_CASES: Array<[string, () => IPushDeviceStore, string, string]> = [
  ['lists a raced token twice', settled('listing'), OWNER, 'a token is listed once'],
  [
    'counts a raced token twice in its tenant',
    settled('tenant count'),
    OWNER,
    'a token is stored once'
  ],
  ['counts a raced token twice for its user', settled('user count'), OWNER, 'its count'],
  [
    'lists a token it let two users register at once under both',
    racing('keeps both'),
    OWNER,
    'a token two users register at once must have one owner'
  ],
  [
    'drops a token two users register at once',
    racing('drops both'),
    OWNER,
    'a token two users register at once must have one owner'
  ],
  [
    'accepts a token with an unpaired surrogate',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> =>
        inner.upsert({ ...device, token: device.token.replace(/\p{Cs}/gu, 'x') }, max)
    })),
    TOKEN,
    'an ill-formed or control-character token was accepted'
  ],
  [
    'accepts a token with a control character',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> =>
        inner.upsert({ ...device, token: device.token.replace(/\p{Cc}/gu, 'x') }, max)
    })),
    TOKEN,
    'an ill-formed or control-character token was accepted'
  ],
  [
    'writes a token it refuses',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> => {
        if (isIllFormed(device)) {
          await inner.upsert({ ...device, token: 'leaked' }, max)
          throw new Error('refused')
        }
        return inner.upsert(device, max)
      }
    })),
    TOKEN,
    'it wrote something'
  ],
  [
    'names the token it refuses',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> => {
        if (isIllFormed(device)) {
          throw new Error(`refused ${device.token}`)
        }
        return inner.upsert(device, max)
      }
    })),
    TOKEN,
    'a refusal must not carry the token'
  ],
  ...ILL_FORMED_CODES.map((code): [string, () => IPushDeviceStore, string, string] => [
    `accepts only the token with the character ${String(code)}`,
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> =>
        inner.upsert(
          { ...device, token: device.token.split(String.fromCodePoint(code)).join('x') },
          max
        )
    })),
    TOKEN,
    'an ill-formed or control-character token was accepted'
  ]),
  [
    'hides the token in a property of its refusal',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> => {
        if (isIllFormed(device)) {
          const refusal = new Error('refused')
          Object.defineProperty(refusal, 'detail', { value: device.token, enumerable: false })
          throw refusal
        }
        return inner.upsert(device, max)
      }
    })),
    TOKEN,
    'a refusal must not carry the token'
  ],
  [
    'buries the token deep in its refusal',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> => {
        if (isIllFormed(device)) {
          throw Object.assign(new Error('refused'), {
            detail: { one: { two: { three: device.token } } }
          })
        }
        return inner.upsert(device, max)
      }
    })),
    TOKEN,
    'a refusal must not carry the token'
  ],
  [
    'counts a token it refuses in its tenant',
    broken((inner) => {
      let hasRefused = false
      return {
        upsert: async (device, max): Promise<PushDeviceUpsert> => {
          if (isIllFormed(device)) {
            hasRefused = true
            throw new Error('refused')
          }
          return inner.upsert(device, max)
        },
        countByTenant: async (tenantId): Promise<number> =>
          (await inner.countByTenant(tenantId)) + (hasRefused ? 1 : 0)
      }
    }),
    TOKEN,
    'it left something behind'
  ],
  [
    'drops a token that holds a surrogate pair',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> =>
        [...device.token].some((character) => character.length === 2)
          ? { isNew: true }
          : inner.upsert(device, max)
    })),
    TOKEN,
    'the pair is kept'
  ],
  [
    'refuses a token that holds a surrogate pair',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> => {
        if ([...device.token].some((character) => character.length === 2)) {
          throw new Error('refused')
        }
        return inner.upsert(device, max)
      }
    })),
    TOKEN,
    'a well-formed token holding a surrogate pair was refused'
  ]
]
