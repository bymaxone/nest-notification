/**
 * @fileoverview The observer and realm helpers give a handler to a promise they leave unawaited.
 * Asserted in a child process, through `__tests__/unhandled.scenarios.ts`: a test worker's `process`
 * never sees a rejection end unhandled.
 * @layer utils
 */

import { NOTIFICATION_ERROR_CODES } from '../../shared/constants/error-codes'
import { inBothProcesses, scenariosForSuite } from '../__tests__/real-process.fixture'

import * as scenarios from './__tests__/unhandled.scenarios'

const batch = scenariosForSuite('src/server/utils/__tests__/unhandled.scenarios.ts', [
  { name: 'spanSettlesAfterTheOperationFailed' },
  { name: 'ownRefusesARejectedPromise' }
])

describe('a rejection a helper does not await at once', () => {
  /* The operation's failure is kept for the caller while the span is still waited for. */
  it('should leave no rejection unhandled while a span settles after the operation failed', async () => {
    const { inProcess, child } = await inBothProcesses(
      scenarios,
      batch,
      'spanSettlesAfterTheOperationFailed'
    )

    expect(inProcess).toBe('the operation failed')
    expect(child).toStrictEqual({ outcome: 'the operation failed', unhandled: [] })
  })

  /* A promise that cannot be pinned is never awaited, so it is handled where it is refused. */
  it('should leave no rejection unhandled when own refuses a rejected promise', async () => {
    const { inProcess, child } = await inBothProcesses(
      scenarios,
      batch,
      'ownRefusesARejectedPromise'
    )

    const refusal = NOTIFICATION_ERROR_CODES.INVALID_SCOPE_IDENTIFIER
    expect(inProcess).toBe(refusal)
    expect(child).toStrictEqual({ outcome: refusal, unhandled: [] })
  })
})
