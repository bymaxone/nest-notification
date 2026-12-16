/**
 * @fileoverview A stopwatch that answers whole milliseconds, for the duration of an audit entry.
 * @layer domain
 */

import { performance } from 'node:perf_hooks'

/**
 * Starts a stopwatch on the monotonic clock.
 *
 * It reads `performance.now()`, not `process.hrtime`, so the clock the observer's `seconds` reads
 * is not disturbed by a second stopwatch running beside it.
 *
 * @returns A function that answers the whole milliseconds elapsed since the start (rounded down).
 */
export function startTimer(): () => number {
  const started = performance.now()
  return (): number => Math.floor(performance.now() - started)
}
