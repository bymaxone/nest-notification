/**
 * @fileoverview The device stores broken in the write rules: what the contract's write and batch
 * cases must catch, one broken store per check.
 * @layer test
 */

import type {
  IPushDeviceStore,
  PushDeviceUpsert
} from '../../server/interfaces/push-device-store.interface'
import { broken } from './broken-push-device-stores'

const WRITE = 'refuses a write it could not read back, and writes nothing'
const BATCH = 'takes at most 500 tokens in one removeMany'

/** One broken store per write rule: what it does, the store, the only case it fails and why. */
export const WRITE_CASES: Array<[string, () => IPushDeviceStore, string, string]> = [
  [
    'accepts a write it should refuse',
    broken((inner) => ({
      upsert: async (device, max): Promise<PushDeviceUpsert> => {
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
