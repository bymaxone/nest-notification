/**
 * @fileoverview Bounds a read in time: a late answer starts no further work.
 * @layer admin
 */

import { NotificationException } from '@bymax-one/nest-notification'

/** What a read checks between its steps. */
export interface Deadline {
  /** Throws `notification.store_unavailable` once the time is up, so no later step starts. */
  assertOpen(): void
}

/**
 * Runs `work` and answers `notification.store_unavailable` when it takes longer than `timeoutMs`
 * or fails for a reason that is not already a {@link NotificationException}; the original error is
 * on `cause`. A refusal the work raised itself passes through unchanged.
 * @param timeoutMs - The longest the work may take.
 * @param work - The read; it calls `deadline.assertOpen()` before each step after the first.
 */
export async function withDeadline<T>(
  timeoutMs: number,
  work: (deadline: Deadline) => Promise<T>
): Promise<T> {
  let isLate = false
  let timer: NodeJS.Timeout | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      isLate = true
      reject(new NotificationException('STORE_UNAVAILABLE', { reason: 'timeout' }))
    }, timeoutMs)
  })
  const deadline: Deadline = {
    assertOpen: (): void => {
      if (isLate) {
        throw new NotificationException('STORE_UNAVAILABLE', { reason: 'timeout' })
      }
    }
  }
  try {
    return await Promise.race([work(deadline), expired])
  } catch (error) {
    if (error instanceof NotificationException) {
      throw error
    }
    throw new NotificationException('STORE_UNAVAILABLE', undefined, { cause: error })
  } finally {
    clearTimeout(timer)
  }
}
