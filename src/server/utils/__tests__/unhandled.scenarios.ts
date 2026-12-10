/**
 * @fileoverview Scenarios of the observer and realm helpers that end with a promise nobody awaits yet,
 * or ever, run by `scenariosForSuite` of `real-process.fixture` in a child process whose own `process`
 * reports what ends unhandled. Each resolves with how the call ended; none uses the test runner.
 * @layer test
 */

import { runInSpan } from '../observe'
import { own } from '../realm-root'

/** An operation that fails at once inside a span that settles 20 ms later without waiting for it. */
export async function spanSettlesAfterTheOperationFailed(): Promise<string> {
  try {
    await runInSpan(
      {
        span: (_name, _attributes, run) => {
          void run()
          return new Promise<never>((_resolve, reject) => setTimeout(reject, 20))
        }
      },
      'notification.send',
      { channel: 'email' },
      () => Promise.reject(new Error('the operation failed'))
    )
    return 'resolved'
  } catch (error) {
    return (error as Error).message
  }
}

/** A rejected promise that takes no new property, handed to `own`. */
export async function ownRefusesARejectedPromise(): Promise<string> {
  try {
    own(Object.preventExtensions(Promise.reject(new Error('rejected'))))
    return 'pinned'
  } catch (error) {
    return (error as { code: string }).code
  }
}
