/**
 * @fileoverview {@link ITestSendThrottle} in process memory, for a single instance and for tests.
 * @layer admin
 */

import { randomBytes } from 'node:crypto'

import type { ITestSendThrottle } from './test-send-throttle'

/** Slots held at once when no bound is given. */
const DEFAULT_MAX_ENTRIES = 10_000

/** Options of {@link InMemoryTestSendThrottle}. */
export interface InMemoryTestSendThrottleOptions {
  /** Milliseconds since the epoch; defaults to `Date.now`. */
  now?: () => number
  /** The most slots held at once; a positive integer, default 10 000. */
  maxEntries?: number
}

/**
 * A map of slots and their expiry. Lapsed slots are dropped when the map is read, and a new key
 * is refused (not evicted for) when it is full of live slots, so a bound never frees a slot early.
 */
export class InMemoryTestSendThrottle implements ITestSendThrottle {
  private readonly slots = new Map<string, { holder: string; expiresAt: number }>()
  private readonly now: () => number
  private readonly maxEntries: number

  /** @param options - See {@link InMemoryTestSendThrottleOptions}. */
  constructor(options: InMemoryTestSendThrottleOptions = {}) {
    const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new TypeError('maxEntries must be a positive integer')
    }
    this.maxEntries = maxEntries
    this.now = options.now ?? Date.now
  }

  /** @inheritdoc */
  async tryAcquire(key: string, ttlSeconds: number): Promise<string | null> {
    const at = this.now()
    this.prune(at)
    if (this.slots.has(key)) {
      return null
    }
    if (this.slots.size >= this.maxEntries) {
      throw new Error('the throttle is full')
    }
    const holder = randomBytes(24).toString('hex')
    this.slots.set(key, { holder, expiresAt: at + ttlSeconds * 1000 })
    return holder
  }

  /** @inheritdoc */
  async release(key: string, owner: string): Promise<void> {
    if (this.slots.get(key)?.holder === owner) {
      this.slots.delete(key)
    }
  }

  /** @inheritdoc */
  async remainingSeconds(key: string): Promise<number | null> {
    const slot = this.slots.get(key)
    const left = slot === undefined ? 0 : slot.expiresAt - this.now()
    return left > 0 ? Math.ceil(left / 1000) : null
  }

  private prune(at: number): void {
    for (const [key, slot] of this.slots) {
      if (slot.expiresAt <= at) {
        this.slots.delete(key)
      }
    }
  }
}
