/**
 * @fileoverview A push batch whose later worker fails while an earlier one is still being waited for
 * leaves no rejection unhandled. Asserted in a child process, through
 * `__tests__/push-unhandled.scenarios.ts`: a test worker's `process` never sees one end unhandled.
 * @layer infrastructure
 */

import { inBothProcesses, scenariosForSuite } from '../__tests__/real-process.fixture'
import { ApnsPushProvider } from './apns-push.provider'
import { FcmPushProvider } from './fcm-push.provider'

import * as scenarios from './__tests__/push-unhandled.scenarios'

const batch = scenariosForSuite('src/server/providers/__tests__/push-unhandled.scenarios.ts', [
  { name: 'apnsLaterWorkerFails' },
  { name: 'fcmLaterWorkerFails' }
])

describe('a push batch whose later worker fails first', () => {
  /* The failure waits for its turn to be awaited, and is handled until then. */
  it.each([
    [ApnsPushProvider.name, 'apnsLaterWorkerFails'],
    [FcmPushProvider.name, 'fcmLaterWorkerFails']
  ])('should fail the %s send and leave no rejection unhandled', async (_adapter, name) => {
    const { inProcess, child } = await inBothProcesses(scenarios, batch, name)

    expect(inProcess).toBe('record broke')
    expect(child).toStrictEqual({ outcome: 'record broke', unhandled: [] })
  })
})
