/**
 * @fileoverview Holds the `templates` option to its rules: it is refused at wiring with a message
 * that names the rule and not the value.
 * @layer observability
 */

import { assertTemplateKeys } from './notification-metric-labels'

const SECRET = 'jane@acme.com-secret'

const holeAfterKey: string[] = ['welcome']
holeAfterKey[2] = 'other_one'

describe('assertTemplateKeys', () => {
  it('should accept a list of label-safe keys and answer them', () => {
    expect(assertTemplateKeys(['welcome', 'password_reset', 'a.b-c'])).toEqual([
      'welcome',
      'password_reset',
      'a.b-c'
    ])
  })

  it('should accept an empty list and a list of exactly 100 keys', () => {
    expect(assertTemplateKeys([])).toEqual([])
    expect(assertTemplateKeys(Array.from({ length: 100 }, (_v, i) => `t${i}`))).toHaveLength(100)
  })

  it.each([
    ['not an array', 'welcome'],
    ['more than 100 keys', Array.from({ length: 101 }, (_v, i) => `t${i}`)],
    ['a non-string key', [42]],
    ['an empty key', ['']],
    ['a key of 65 characters', ['a'.repeat(65)]],
    ['an upper-case key', ['Welcome']],
    ['a key with an at sign', [SECRET]],
    ['a key with a space', ['a b']],
    ['the none key', ['none']],
    ['the other key', ['other']],
    ['a duplicate key', ['welcome', 'welcome']],
    ['a string that spreads into keys', 'abc'],
    ['a set of valid keys', new Set(['welcome'])],
    ['an array-like object of valid keys', { length: 1, 0: 'welcome' }],
    ['a hole in the list', new Array<string>(1)],
    ['a hole after a key', holeAfterKey]
  ])('should refuse %s, naming the rule and never the value', (_name, value) => {
    let message = ''
    try {
      assertTemplateKeys(value)
    } catch (error) {
      message = (error as Error).message
    }

    expect(message).toBe(
      'NotificationObservabilityModule: templates must be an array of at most 100 distinct keys, ' +
        'each of 1 to 64 characters from a-z, 0-9, _, . and -, and none of them "none" or "other"'
    )
    expect(message).not.toContain(SECRET)
    expect(message).not.toContain('welcome')
  })

  it('should accept a key of exactly 64 characters', () => {
    expect(assertTemplateKeys(['a'.repeat(64)])).toHaveLength(1)
  })
})
