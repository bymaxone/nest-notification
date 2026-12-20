/**
 * @fileoverview The slot a test send takes before it renders anything, and how a key for it is
 * built from the tenant and the administrator.
 * @layer admin
 */

import { createHash } from 'node:crypto'

/** Every key of the throttle starts here, so it shares a Redis database without meeting another. */
export const TEST_SEND_KEY_PREFIX = 'bymax-notification:test-send:'

/**
 * A short-lived slot per `(tenant, administrator)`. A host with its own store implements this.
 *
 * `tryAcquire` is one atomic step (on Redis, `SET key token NX EX ttl`). `release` must be a
 * compare-and-delete: it removes the slot only while the stored value still equals `token`, so a
 * caller whose slot lapsed never frees the slot of the caller that took it next. A bare delete is
 * not a valid `release`.
 */
export interface ITestSendThrottle {
  /**
   * Takes the slot for `ttlSeconds`.
   * @param key - The slot; carries no address (see {@link testSendKey}).
   * @param ttlSeconds - How long the slot is held.
   * @returns A random owner token, or `null` when the slot is held.
   */
  tryAcquire(key: string, ttlSeconds: number): Promise<string | null>
  /**
   * Frees the slot when `token` is still the one that holds it; otherwise does nothing.
   * @param key - The slot.
   * @param token - The token `tryAcquire` returned.
   */
  release(key: string, token: string): Promise<void>
  /**
   * How long a held slot has left, so a refused caller is told when to come back.
   * @param key - The slot.
   * @returns Whole seconds, rounded up, or `null` when the slot is not held. A store that leaves
   *   this out, or answers anything else, has the refusal name the configured cooldown instead.
   */
  remainingSeconds?(key: string): Promise<number | null>
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

/**
 * The slot of one administrator in one tenant: `sha256(sha256(tenantId):sha256(actorUserId))`
 * under {@link TEST_SEND_KEY_PREFIX}. Each part is hashed to a fixed length before the join, so
 * `('a:b', 'c')` and `('a', 'b:c')` are two keys; the recipient is not part of it.
 * @param tenantId - Validated, non-empty.
 * @param actorUserId - Validated, non-empty.
 */
export function testSendKey(tenantId: string, actorUserId: string): string {
  return `${TEST_SEND_KEY_PREFIX}${sha256(`${sha256(tenantId)}:${sha256(actorUserId)}`)}`
}

/**
 * The slot of one administrator for a test send of the platform itself:
 * `platform:sha256(actorUserId)` under {@link TEST_SEND_KEY_PREFIX}. A tenant's slot is the prefix
 * and one 64-character digest, so the two never meet: this one is 9 characters longer and has a
 * colon where a digest has none.
 * @param actorUserId - Validated, non-empty.
 */
export function testSendPlatformKey(actorUserId: string): string {
  return `${TEST_SEND_KEY_PREFIX}platform:${sha256(actorUserId)}`
}
