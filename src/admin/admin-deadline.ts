/**
 * @fileoverview Bounds a read in time: a late answer starts no further work.
 * @layer admin
 */

import { NotificationException } from '@bymax-one/nest-notification'

/** The store a refusal names, so a console can say which one did not answer. */
export type AdminStore =
  | 'delivery_log'
  | 'test_send_throttle'
  | 'template_renderer'
  | 'push_device_store'
  | 'email_send'
  | 'config'

/** What a read runs its awaited steps through. */
export interface Deadline {
  /** Throws `notification.store_unavailable` once the time is up, so no later step starts. */
  assertOpen(): void
  /** The milliseconds left before the time is up; never below zero. */
  remainingMs(): number
  /**
   * Runs one awaited step: it does not start once the time is up, and its answer is refused when
   * the time ran out while it was pending, so a late answer starts no further work.
   * @param work - The step; a read awaits nothing outside a step.
   * @param store - The store this step asks, when it is not the read's own.
   */
  step<T>(work: () => Promise<T>, store?: AdminStore): Promise<T>
  /** The store a refusal raised now names: the pending step's, else the read's own. */
  storeNow(): AdminStore
}

/**
 * Runs `work` and answers `notification.store_unavailable` when it takes longer than `timeoutMs`
 * or fails for a reason that is not already a {@link NotificationException}; the original error is
 * on `cause`. A refusal the work raised itself passes through unchanged.
 * @param timeoutMs - The longest the work may take.
 * @param work - The read; it awaits only through `deadline.step()`.
 * @param store - The store the read asks; every refusal carries it as `details.store`.
 */
export async function withDeadline<T>(
  timeoutMs: number,
  work: (deadline: Deadline) => Promise<T>,
  store: AdminStore
): Promise<T> {
  let pending: AdminStore = store
  const startedAt = Date.now()
  let isLate = false
  let timer: NodeJS.Timeout | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      isLate = true
      reject(new NotificationException('STORE_UNAVAILABLE', { reason: 'timeout', store: pending }))
    }, timeoutMs)
  })
  const assertOpen = (): void => {
    if (isLate) {
      throw new NotificationException('STORE_UNAVAILABLE', { reason: 'timeout', store: pending })
    }
  }
  const deadline: Deadline = {
    assertOpen,
    remainingMs: () => Math.max(0, timeoutMs - (Date.now() - startedAt)),
    storeNow: () => pending,
    step: async <T>(step: () => Promise<T>, own?: AdminStore): Promise<T> => {
      assertOpen()
      const before = pending
      pending = own ?? before
      // Restored on an answer only: a failure keeps the store that failed for the refusal.
      const answer = await step()
      pending = before
      assertOpen()
      return answer
    }
  }
  try {
    return await Promise.race([work(deadline), expired])
  } catch (error) {
    if (error instanceof NotificationException) {
      throw error
    }
    throw new NotificationException('STORE_UNAVAILABLE', { store: pending }, { cause: error })
  } finally {
    clearTimeout(timer)
  }
}
