/**
 * @fileoverview Makes the package's own name resolve, in a child process, to the one export the
 * health indicator reads from it. Imported before the indicator, so the bundle's `require` of the
 * package finds it: a child process has no test runner to map the name to the source.
 * @layer test
 */

import { fakePeer } from '../../server/__tests__/fake-peer'

fakePeer('@bymax-one/nest-notification', {
  BYMAX_NOTIFICATION_EMAIL_PROVIDER: Symbol('BYMAX_NOTIFICATION_EMAIL_PROVIDER')
})
