/**
 * @fileoverview Holds the readiness check's options to one rule each: a cache window is a positive
 * safe integer, the verification timeout an integer a timer holds, and a refusal names the option,
 * never the value.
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

const WINDOW_NAMES = ['successTtlMs', 'failureTtlMs'] as const
const TIMER_CEILING = 2_147_483_647

function refusal(options: unknown): string {
  try {
    build(options)
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

describe('NotificationHealthIndicator options', () => {
  describe.each(OPTION_NAMES)('%s', (name) => {
    it.each(REFUSED)('should refuse %s, naming the option and never the value', (_label, value) => {
      const bound =
        name === 'timeoutMs'
          ? `a positive integer of at most ${TIMER_CEILING}`
          : 'a positive integer'
      expect(refusal({ [name]: value })).toBe(
        `NotificationHealthIndicator: ${name} must be ${bound}`
      )
    })

    it.each([1, 4000, TIMER_CEILING])('should accept %i', (value) => {
      expect(() => build({ [name]: value })).not.toThrow()
    })

    it('should accept the option left out', () => {
      expect(() => build({})).not.toThrow()
      expect(() => build(undefined)).not.toThrow()
    })
  })

  describe.each(WINDOW_NAMES)('%s above a timer', (name) => {
    it('should accept the largest safe integer, since a window is only compared with the clock', () => {
      expect(() => build({ [name]: Number.MAX_SAFE_INTEGER })).not.toThrow()
    })
  })

  describe('timeoutMs above a timer', () => {
    it.each([TIMER_CEILING + 1, Number.MAX_SAFE_INTEGER])(
      'should refuse %i, which a timer turns into one millisecond',
      (value) => {
        expect(refusal({ timeoutMs: value })).toBe(
          `NotificationHealthIndicator: timeoutMs must be a positive integer of at most ${TIMER_CEILING}`
        )
      }
    )
  })

  it('should refuse the first option that is wrong when several are', () => {
    expect(() => build({ successTtlMs: NaN, failureTtlMs: -1 })).toThrow(/successTtlMs/u)
  })
})
