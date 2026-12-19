/**
 * @fileoverview Holds `received`, the words a refusal uses for what the host gave, to naming every
 * kind of value and showing only those that cannot be a credential: a number, a bigint and a
 * boolean. A string, a symbol, a function (whose source would print), an object and an array are
 * named by kind and never printed.
 * @layer application
 */

import { assertDurationAtMost, MAX_DURATION_SECONDS, received } from './option-numbers'

describe('received', () => {
  it.each([
    [NaN, 'NaN'],
    [Infinity, 'Infinity'],
    [-1, '-1'],
    [2.5, '2.5'],
    [451n, '451'],
    [true, 'true'],
    [false, 'false']
  ])('should show %p', (value, expected) => {
    expect(received(value)).toBe(expected)
  })

  it.each([
    ['SENTINEL_9d3a', 'a string'],
    ['', 'a string'],
    [Symbol('SENTINEL_9d3a'), 'a symbol'],
    [() => 'SENTINEL_9d3a', 'a function'],
    [function named() {}, 'a function'],
    [null, 'null'],
    [undefined, 'undefined'],
    [[], 'an array'],
    [['SENTINEL_9d3a'], 'an array'],
    [{}, 'an object'],
    [{ toString: () => 'SENTINEL_9d3a' }, 'an object'],
    [new Date(0), 'an object']
  ])('should name %p by kind', (value, expected) => {
    expect(received(value)).toBe(expected)
  })

  it('should never print a string, a symbol description or a function source', () => {
    for (const value of ['SENTINEL_9d3a', Symbol('SENTINEL_9d3a'), () => 'SENTINEL_9d3a']) {
      expect(received(value)).not.toContain('SENTINEL')
    }
  })
})

describe('assertDurationAtMost', () => {
  it('should hold the limit to the longest duration whose milliseconds are exact', () => {
    expect(MAX_DURATION_SECONDS).toBe(9_007_199_254_740)
    expect(MAX_DURATION_SECONDS * 1000).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER)
    expect((MAX_DURATION_SECONDS + 1) * 1000).toBeGreaterThan(Number.MAX_SAFE_INTEGER)
  })

  it.each([undefined, 0, 0.5, 1.5, MAX_DURATION_SECONDS])('should accept %p', (value) => {
    expect(() => assertDurationAtMost('otp.x', value)).not.toThrow()
  })

  it.each([MAX_DURATION_SECONDS + 1, 1e21, Number.MAX_SAFE_INTEGER])(
    'should refuse %p, naming the option and the value',
    (value) => {
      expect(() => assertDurationAtMost('otp.x', value)).toThrow(
        `[BymaxNotificationModule] options.otp.x must be at most 9007199254740, got ${String(value)}`
      )
    }
  )

  // The kind of a value is another check's to refuse; this one reads only a number.
  it.each(['99999999999999999999', null, {}, [], true])(
    'should leave %p to the other checks',
    (value) => {
      expect(() => assertDurationAtMost('otp.x', value)).not.toThrow()
    }
  )
})
