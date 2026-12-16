/**
 * @fileoverview Pins `maskLogRecipient`: an address keeps its first character and its domain,
 * anything else keeps its last six characters, a value of six characters or fewer is unchanged, and
 * a character made of two code units is not split.
 * @layer domain
 */

import { maskLogRecipient } from './mask-log-recipient'

describe('maskLogRecipient', () => {
  it('keeps the first character and the domain of an address', () => {
    expect(maskLogRecipient('john@example.com')).toBe('j***@example.com')
  })

  it('hides the whole local part of an address that has none to keep', () => {
    expect(maskLogRecipient('@example.com')).toBe('***@example.com')
  })

  it('keeps no asterisk as the first character', () => {
    expect(maskLogRecipient('*x@example.com')).toBe('***@example.com')
  })

  it('masks up to the last at-sign when the local part holds one', () => {
    expect(maskLogRecipient('a@b@example.com')).toBe('a***@example.com')
  })

  it('keeps the last six characters of anything that is not an address', () => {
    expect(maskLogRecipient('abcdefghij')).toBe('efghij')
  })

  it('keeps a value of six characters or fewer as it is', () => {
    expect(maskLogRecipient('abcdef')).toBe('abcdef')
    expect(maskLogRecipient('abc')).toBe('abc')
    expect(maskLogRecipient('')).toBe('')
  })

  it('does not split a character made of two code units', () => {
    expect(maskLogRecipient('😀@example.com')).toBe('😀***@example.com')
    expect(maskLogRecipient('x😀😀😀😀😀😀')).toBe('😀😀😀😀😀😀')
  })

  it.each(['john@example.com', '@example.com', 'abcdefghij', 'abc', '', 'a@b@c.d'])(
    'answers a masked %j unchanged',
    (recipient) => {
      const once = maskLogRecipient(recipient)
      expect(maskLogRecipient(once)).toBe(once)
    }
  )
})
