/**
 * @fileoverview Holds the input checks to the table of the admin design: each bound is accepted at
 * its edge and refused one past it, and a refusal names the field and never the value.
 * @layer admin
 */

import type { NotificationException } from '@bymax-one/nest-notification'

import { resolveAdminOptions } from './admin-options'
import type { ResolvedAdminOptions } from './admin-options'
import {
  assertKey,
  assertActorUserId,
  assertTenantId,
  checkDeliveryFilters,
  checkVariables,
  resolveLocale
} from './admin-validation'

let OPTIONS: ResolvedAdminOptions

beforeAll(() => {
  OPTIONS = resolveAdminOptions({ maxWindowMs: 1000, defaultLimit: 5, maxLimit: 10 })
})

/** The refusal an attempt raises. */
function refusal(attempt: () => unknown): NotificationException {
  try {
    attempt()
  } catch (error) {
    return error as NotificationException
  }
  throw new Error('no refusal was raised')
}

/** The code and details of a refusal. */
function describeRefusal(attempt: () => unknown): { code: string; details: unknown } {
  const error = refusal(attempt)
  const body = error.getResponse() as { error: { details: unknown } }
  return { code: error.code, details: body.error.details }
}

describe('assertTenantId', () => {
  it('should accept a tenant id of 128 characters', () => {
    expect(assertTenantId('a'.repeat(128))).toBe('a'.repeat(128))
  })

  it.each([
    ['blank', '   '],
    ['empty', ''],
    ['too long', 'a'.repeat(129)],
    ['a newline', 'a\nb'],
    ['a NUL', 'a\u0000b'],
    ['a DEL', 'a\u007fb'],
    ['not a string', 7]
  ])('should refuse %s', (_name, value) => {
    expect(describeRefusal(() => assertTenantId(value))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'tenantId' }
    })
  })

  it('should accept a space and a unit separator below 0x20 only as refusals', () => {
    expect(assertTenantId('a b')).toBe('a b')
    expect(() => assertTenantId('a\u001fb')).toThrow()
  })
})

describe('assertKey', () => {
  it('should accept 1 and 128 characters of the allowed set', () => {
    expect(assertKey('key', 'a')).toBe('a')
    expect(assertKey('key', 'A_b.c-9'.padEnd(128, 'x'))).toHaveLength(128)
  })

  it.each(['', 'a'.repeat(129), 'a b', 'a/b', 'é', 5])('should refuse %p', (value) => {
    expect(describeRefusal(() => assertKey('template', value))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'template' }
    })
  })
})

describe('resolveLocale', () => {
  it('should answer the default when none is given', () => {
    expect(resolveLocale(undefined, 'en')).toBe('en')
  })

  it.each(['en', 'pt-BR', 'zh-Hant-TW', 'de-1996'])('should accept %s', (locale) => {
    expect(resolveLocale(locale, 'en')).toBe(locale)
  })

  it.each([
    '',
    'e',
    'en_US',
    'en-',
    'x'.repeat(36),
    'en us',
    5,
    `en-${['a', 'b', 'c', 'd'].map((c) => c.repeat(8)).join('-')}`
  ])('should refuse %p', (locale) => {
    expect(describeRefusal(() => resolveLocale(locale, 'en'))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'locale' }
    })
  })

  it('should accept a tag of exactly 35 characters', () => {
    const tag = `en-${'a'.repeat(8)}-${'b'.repeat(8)}-${'c'.repeat(8)}-ddddd`

    expect(tag).toHaveLength(35)
    expect(resolveLocale(tag, 'en')).toBe(tag)
  })
})

describe('checkDeliveryFilters', () => {
  const window = { from: 1000, to: 2000 }

  it('should apply the default page size and keep the filters', () => {
    expect(
      checkDeliveryFilters(
        { ...window, channel: 'push', result: 'failed', template: 'welcome', cursor: 'c' },
        OPTIONS
      )
    ).toEqual({
      channel: 'push',
      result: 'failed',
      template: 'welcome',
      from: 1000,
      to: 2000,
      limit: 5,
      cursor: 'c'
    })
  })

  it('should leave unset filters undefined', () => {
    expect(checkDeliveryFilters(window, OPTIONS)).toEqual({
      channel: undefined,
      result: undefined,
      template: undefined,
      from: 1000,
      to: 2000,
      limit: 5,
      cursor: undefined
    })
  })

  it.each(['email', 'push', 'otp'] as const)('should accept the channel %s', (channel) => {
    expect(checkDeliveryFilters({ ...window, channel }, OPTIONS).channel).toBe(channel)
  })

  it.each(['sent', 'failed'] as const)('should accept the result %s', (result) => {
    expect(checkDeliveryFilters({ ...window, result }, OPTIONS).result).toBe(result)
  })

  it.each([
    ['channel', { channel: '' }],
    ['channel', { channel: 'sms' }],
    ['result', { result: '' }],
    ['result', { result: 'queued' }]
  ])('should refuse an unknown %s', (field, patch) => {
    expect(describeRefusal(() => checkDeliveryFilters({ ...window, ...patch }, OPTIONS))).toEqual({
      code: 'notification.invalid_query',
      details: { field }
    })
  })

  it('should accept a page size of exactly 1', () => {
    expect(checkDeliveryFilters({ ...window, limit: 1 }, OPTIONS).limit).toBe(1)
  })

  it('should accept a window of exactly maxWindowMs and a limit of exactly maxLimit', () => {
    expect(checkDeliveryFilters({ from: 0, to: 1000, limit: 10 }, OPTIONS).limit).toBe(10)
  })

  it('should refuse a window one past maxWindowMs with limit_exceeded, never clamping it', () => {
    expect(describeRefusal(() => checkDeliveryFilters({ from: 0, to: 1001 }, OPTIONS))).toEqual({
      code: 'notification.limit_exceeded',
      details: { field: 'window', max: 1000 }
    })
  })

  it('should refuse a limit one past maxLimit with limit_exceeded, never clamping it', () => {
    expect(describeRefusal(() => checkDeliveryFilters({ ...window, limit: 11 }, OPTIONS))).toEqual({
      code: 'notification.limit_exceeded',
      details: { field: 'limit', max: 10 }
    })
  })

  it.each([
    ['a missing from', { to: 2000 }, 'from'],
    ['a missing to', { from: 1000 }, 'to'],
    ['a fractional from', { from: 1.5, to: 2000 }, 'from'],
    ['a non-finite to', { from: 1000, to: Infinity }, 'to'],
    ['from equal to to', { from: 1000, to: 1000 }, 'to'],
    ['from after to', { from: 2000, to: 1000 }, 'to'],
    ['an unknown channel', { ...window, channel: 'sms' }, 'channel'],
    ['an unknown result', { ...window, result: 'skipped' }, 'result'],
    ['a zero limit', { ...window, limit: 0 }, 'limit'],
    ['a fractional limit', { ...window, limit: 1.5 }, 'limit'],
    ['an empty cursor', { ...window, cursor: '' }, 'cursor'],
    ['a numeric cursor', { ...window, cursor: 7 }, 'cursor'],
    ['a bad template', { ...window, template: 'a b' }, 'template']
  ])('should refuse %s naming %s only', (_name, input, field) => {
    expect(describeRefusal(() => checkDeliveryFilters(input, OPTIONS))).toEqual({
      code: 'notification.invalid_query',
      details: { field }
    })
  })

  it.each([null, undefined, 'x', 5])('should refuse the query %p', (input) => {
    expect(describeRefusal(() => checkDeliveryFilters(input, OPTIONS))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'query' }
    })
  })
})

describe('checkVariables', () => {
  it('should answer an empty map when none are given', () => {
    expect(checkVariables(undefined).size).toBe(0)
  })

  it('should keep a plain object and one without a prototype', () => {
    expect([...checkVariables({ a: 'x', 'b.c': 'y' })]).toEqual([
      ['a', 'x'],
      ['b.c', 'y']
    ])
    expect([...checkVariables(Object.assign(Object.create(null), { a: 'x' }) as object)]).toEqual([
      ['a', 'x']
    ])
  })

  it('should accept 50 variables and a value of 2,000 characters', () => {
    const fifty = Object.fromEntries(Array.from({ length: 50 }, (_unused, i) => [`v${i}`, 'x']))

    expect(checkVariables(fifty).size).toBe(50)
    expect(checkVariables({ a: 'x'.repeat(2000) }).get('a')).toHaveLength(2000)
  })

  it('should refuse 51 variables and a value of 2,001 characters with limit_exceeded', () => {
    const many = Object.fromEntries(Array.from({ length: 51 }, (_unused, i) => [`v${i}`, 'x']))

    expect(describeRefusal(() => checkVariables(many))).toEqual({
      code: 'notification.limit_exceeded',
      details: { field: 'variables', max: 50 }
    })
    expect(describeRefusal(() => checkVariables({ a: 'x'.repeat(2001) }))).toEqual({
      code: 'notification.limit_exceeded',
      details: { field: 'variables', max: 2000 }
    })
  })

  it.each([
    ['an array', []],
    ['a string', 'x'],
    ['null', null],
    ['a class instance', new Date()],
    ['a non-string value', { a: 5 }],
    ['a name with a space', { 'a b': 'x' }]
  ])('should refuse %s', (_name, value) => {
    expect(describeRefusal(() => checkVariables(value)).details).toEqual({ field: 'variables' })
  })

  it('should treat __proto__ as a name, never as a prototype', () => {
    const parsed = JSON.parse('{"__proto__":"x"}') as object

    expect([...checkVariables(parsed)]).toEqual([['__proto__', 'x']])
  })
})

describe('assertActorUserId', () => {
  it('should accept an id of 128 characters and one with a space', () => {
    expect(assertActorUserId('a'.repeat(128))).toBe('a'.repeat(128))
    expect(assertActorUserId('a b')).toBe('a b')
  })

  it.each([
    ['blank', '   '],
    ['empty', ''],
    ['too long', 'a'.repeat(129)],
    ['a newline', 'a\nb'],
    ['a NUL', 'a\u0000b'],
    ['a DEL', 'a\u007fb'],
    ['a unit separator', 'a\u001fb'],
    ['not a string', 7],
    ['missing', undefined]
  ])('should refuse %s under its own field', (_name, value) => {
    expect(describeRefusal(() => assertActorUserId(value))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'actorUserId' }
    })
  })
})
