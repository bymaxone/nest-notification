/**
 * @fileoverview Bounds a read in time: a late answer starts no further work.
 * @layer admin
 */

import { NotificationException } from '@bymax-one/nest-notification'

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
   */
  step<T>(work: () => Promise<T>): Promise<T>
}

/**
 * Runs `work` and answers `notification.store_unavailable` when it takes longer than `timeoutMs`
 * or fails for a reason that is not already a {@link NotificationException}; the original error is
 * on `cause`. A refusal the work raised itself passes through unchanged.
 * @param timeoutMs - The longest the work may take.
 * @param work - The read; it awaits only through `deadline.step()`.
 */
export async function withDeadline<T>(
  timeoutMs: number,
  work: (deadline: Deadline) => Promise<T>
): Promise<T> {
  const startedAt = Date.now()
  let isLate = false
  let timer: NodeJS.Timeout | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      isLate = true
      reject(new NotificationException('STORE_UNAVAILABLE', { reason: 'timeout' }))
    }, timeoutMs)
  })
  const assertOpen = (): void => {
    if (isLate) {
      throw new NotificationException('STORE_UNAVAILABLE', { reason: 'timeout' })
    }
  }
  const deadline: Deadline = {
    assertOpen,
    remainingMs: () => Math.max(0, timeoutMs - (Date.now() - startedAt)),
    step: async <T>(step: () => Promise<T>): Promise<T> => {
      assertOpen()
      const answer = await step()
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
    throw new NotificationException('STORE_UNAVAILABLE', undefined, { cause: error })
  } finally {
    clearTimeout(timer)
  }
}
