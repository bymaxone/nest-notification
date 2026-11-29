/**
 * @fileoverview Holds the mark of an accepted send's answer: an own `then` that is not a function,
 * which stops a promise from reading a `then` planted on a prototype.
 * @layer util
 */

import { accepted, isAccepted } from './accepted-answer'

describe('accepted', () => {
  // The own `then` is what keeps a prototype's `then` out of reach, and it stays off the answer's
  // keys so nothing that lists or serializes the answer sees it.
  it('should give the answer a fixed, hidden then that is not a function', () => {
    const answer = accepted({ messageId: 'm1' })

    expect(Object.getOwnPropertyDescriptor(answer, 'then')).toStrictEqual({
      value: undefined,
      writable: false,
      enumerable: false,
      configurable: false
    })
    expect(isAccepted(answer)).toBe(true)
  })
})
