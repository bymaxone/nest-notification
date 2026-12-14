/**
 * @fileoverview Every injection token the module declares is part of the public entry point.
 * @layer test
 */

import * as constants from './bymax-notification.constants'
import * as entry from './index'

// The audit sink wraps the host's repository and is deliberately not public.
const tokens = Object.entries<unknown>(constants).filter(
  ([name, value]) => typeof value === 'symbol' && name !== 'BYMAX_NOTIFICATION_AUDIT_SINK'
)

describe('the injection tokens of the server entry point', () => {
  it('finds the tokens to check', () => {
    expect(tokens.length).toBeGreaterThan(5)
  })

  it.each(tokens)('exports %s', (name, token) => {
    expect((entry as Record<string, unknown>)[name]).toBe(token)
  })
})
