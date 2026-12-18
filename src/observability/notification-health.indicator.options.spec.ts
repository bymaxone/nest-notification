/**
 * @fileoverview Holds the readiness check's options to the rule the admin console holds the same
 * options to: each window is a positive safe integer, and a refusal names the option, never the value.
 * @layer observability
 */

import { NotificationHealthIndicator } from './notification-health.indicator'
import type { NotificationHealthOptions } from './notification-health.indicator'

const OPTION_NAMES = ['successTtlMs', 'failureTtlMs', 'timeoutMs'] as const

const REFUSED: ReadonlyArray<readonly [string, unknown]> = [
  ['Infinity', Infinity],
  ['-Infinity', -Infinity],
  ['NaN', NaN],
  ['zero', 0],
  ['a negative number', -1],
  ['a fraction', 1.5],
  ['a number above the safe integers', Number.MAX_SAFE_INTEGER + 1],
  ['a numeric string', '5000'],
  ['null', null],
  ['an object', {}]
]

function build(options: unknown): NotificationHealthIndicator {
  return new NotificationHealthIndicator(undefined, options as NotificationHealthOptions)
}

describe('NotificationHealthIndicator options', () => {
  describe.each(OPTION_NAMES)('%s', (name) => {
    it.each(REFUSED)('should refuse %s, naming the option and never the value', (_label, value) => {
      let message = ''
      try {
        build({ [name]: value })
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).toBe(`NotificationHealthIndicator: ${name} must be a positive integer`)
    })

    it.each([1, 4000, Number.MAX_SAFE_INTEGER])('should accept %i', (value) => {
      expect(() => build({ [name]: value })).not.toThrow()
    })

    it('should accept the option left out', () => {
      expect(() => build({})).not.toThrow()
      expect(() => build(undefined)).not.toThrow()
    })
  })

  it('should refuse the first option that is wrong when several are', () => {
    expect(() => build({ successTtlMs: NaN, failureTtlMs: -1 })).toThrow(/successTtlMs/u)
  })
})
