/**
 * @fileoverview `scopeIdentifier`: what a stored `tenantId` or `userId` may be.
 * @layer test
 */

import { MAX_ID_LENGTH, scopeIdentifier } from './scope-identifier'

describe('scopeIdentifier', () => {
  // The bound is inclusive, and the value is answered as it came.
  it('should answer an identifier of 128 characters', () => {
    const value = 'i'.repeat(MAX_ID_LENGTH)

    expect(MAX_ID_LENGTH).toBe(128)
    expect(scopeIdentifier('Owner', 'tenantId', value)).toBe(value)
  })

  // The refusal names who refused, what, and why.
  it('should refuse a longer one, naming the owner and the parameter', () => {
    expect(() => scopeIdentifier('Owner', 'userId', 'i'.repeat(129))).toThrow(
      expect.objectContaining({
        message: '[Owner] userId longer than 128 characters',
        status: 400
      })
    )
  })

  // Blank values and control characters are refused as in every scope of the library.
  it.each([undefined, 5, '  ', 'a\n'])('should refuse %p', (value) => {
    expect(() => scopeIdentifier('Owner', 'userId', value)).toThrow(/^\[Owner\] userId /)
  })
})
