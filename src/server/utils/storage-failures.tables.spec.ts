/**
 * @fileoverview Pins `OPERATIONS` by exact value. A mutation run does not change a member of an `as
 * const` table, so only an assertion on the whole value keeps each entry in place.
 * @layer utils
 */

import { OPERATIONS } from './storage-failures'

describe('storage operation table', () => {
  // Every storage operation that returns a promise, required and optional alike.
  it('should list exactly the promise-returning storage operations', () => {
    expect(OPERATIONS).toStrictEqual([
      'set',
      'get',
      'consumeAttempt',
      'update',
      'delete',
      'deleteIfCode',
      'tryAcquireCooldown',
      'getCooldown',
      'clearCooldown',
      'getFailures',
      'recordFailure',
      'clearFailures'
    ])
  })
})
