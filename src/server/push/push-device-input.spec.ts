/**
 * @fileoverview What `register` and `unregister` accept, and that a refusal never quotes it.
 * @layer test
 */

import { NotificationException } from '../errors/notification-exception'
import { MAX_PUSH_TOKEN_LENGTH } from '../utils/push-send-input'

import { DEVICE_ID_LENGTH } from './push-device-options'
import {
  MAX_DEVICE_LABEL_LENGTH,
  MAX_DEVICE_TOKEN_LENGTH,
  MIN_DEVICE_TOKEN_LENGTH,
  registrationOf,
  unregistrationOf
} from './push-device-input'

const TOKEN = 'planted-token-0123456789abcdef'
const valid = { tenantId: 't', userId: 'u', token: TOKEN, platform: 'ios' }

const refusal = (call: () => unknown): NotificationException => {
  try {
    call()
  } catch (error) {
    return error as NotificationException
  }
  throw new Error('expected a refusal')
}

/** An object whose fields are getters that count how often each one is read. */
const withReads = (reads: Record<string, number>, fields: Record<string, unknown>): object =>
  Object.defineProperties(
    {},
    Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [
        key,
        {
          enumerable: true,
          get: (): unknown => {
            reads[key] = (reads[key] ?? 0) + 1
            return value
          }
        }
      ])
    )
  )

/** What a refusal shows a caller: its message and its response, as text. */
const shown = (error: NotificationException): string =>
  `${error.message} ${JSON.stringify(error.getResponse())}`

const PLANTED = 'PLANTED'
const objectOf = (text: string): object => ({ toString: () => text })

describe('registrationOf', () => {
  it('should read each field exactly once and trim the label', () => {
    const reads: Record<string, number> = {}
    const input = withReads(reads, {
      tenantId: 't',
      userId: 'u',
      token: TOKEN,
      platform: 'ios',
      label: '  Phone  '
    })
    expect(registrationOf(input)).toEqual({
      tenantId: 't',
      userId: 'u',
      token: TOKEN,
      platform: 'ios',
      label: 'Phone'
    })
    expect(reads).toEqual({ tenantId: 1, userId: 1, token: 1, platform: 1, label: 1 })
  })

  it('should leave the label out when none was given', () => {
    expect(registrationOf(valid)).not.toHaveProperty('label')
  })

  it('should bound a token by the same constant PushService does', () => {
    expect(MAX_DEVICE_TOKEN_LENGTH).toBe(MAX_PUSH_TOKEN_LENGTH)
    expect(MIN_DEVICE_TOKEN_LENGTH).toBe(16)
  })

  it.each([
    [MIN_DEVICE_TOKEN_LENGTH - 1, false],
    [MIN_DEVICE_TOKEN_LENGTH, true],
    [MAX_PUSH_TOKEN_LENGTH, true],
    [MAX_PUSH_TOKEN_LENGTH + 1, false]
  ])('should judge a token of %i characters: accepted %s', (length, accepted) => {
    const call = () => registrationOf({ ...valid, token: 'a'.repeat(length) })
    if (accepted) {
      expect(call()).toMatchObject({ token: 'a'.repeat(length) })
    } else {
      expect(refusal(call).code).toBe('notification.push_invalid_device')
    }
  })

  it.each([
    ['a space', 'planted token 0123456789'],
    ['a tab', 'planted\ttoken0123456789'],
    ['a newline', 'planted\ntoken0123456789'],
    ['a lone surrogate', 'planted-token-\ud800-0123456789'],
    ['a NUL', 'planted\u0000token0123456789'],
    ['the last C0 control', 'planted\u001ftoken0123456789'],
    ['DEL', 'planted\u007ftoken0123456789'],
    ['a number', 1234567890123456],
    ['null', null]
  ])('should refuse a token with %s', (_name, token) => {
    const error = refusal(() => registrationOf({ ...valid, token }))
    expect(error.code).toBe('notification.push_invalid_device')
    expect(error.getStatus()).toBe(400)
  })

  it.each([
    ['the first C1 control', 'planted\u0080token0123456789'],
    ['NEL', 'planted\u0085token0123456789'],
    ['the last C1 control', 'planted\u009ftoken0123456789'],
    ['a right-to-left override', 'planted\u202etoken0123456789'],
    ['a left-to-right mark', 'planted\u200etoken0123456789'],
    ['a right-to-left mark', 'planted\u200ftoken0123456789'],
    ['an isolate', 'planted\u2066token0123456789'],
    ['an Arabic letter mark', 'planted\u061ctoken0123456789']
  ])('should refuse a token with %s, as the store does', (_name, token) => {
    const error = refusal(() => registrationOf({ ...valid, token }))
    expect(error.code).toBe('notification.push_invalid_device')
    expect(error.getStatus()).toBe(400)
  })

  it.each(['planted~token0123456789', 'planted\u00a1token0123456789'])(
    'should accept a token whose characters sit next to the controls: %j',
    (token) => {
      expect(registrationOf({ ...valid, token })).toMatchObject({ token })
    }
  )

  it.each(['ios', 'android', 'web'])('should accept the platform %s', (platform) => {
    expect(registrationOf({ ...valid, platform })).toMatchObject({ platform })
  })

  it.each(['windows', '', 'IOS', 1, undefined])('should refuse the platform %p', (platform) => {
    expect(refusal(() => registrationOf({ ...valid, platform })).code).toBe(
      'notification.push_invalid_device'
    )
  })

  it.each([
    ['blank', '   '],
    ['over the bound', 'x'.repeat(MAX_DEVICE_LABEL_LENGTH + 1)],
    ['with a control character', 'Pho\u0000ne'],
    ['with the last C0 control', 'Pho\u001fne'],
    ['with DEL', 'Pho\u007fne'],
    ['ill-formed', 'Pho\ud800ne'],
    ['not a string', 7]
  ])('should refuse a label that is %s', (_name, label) => {
    expect(refusal(() => registrationOf({ ...valid, label })).code).toBe(
      'notification.push_invalid_device'
    )
  })

  it('should accept a label of the longest length after trimming', () => {
    const label = 'x'.repeat(MAX_DEVICE_LABEL_LENGTH)
    expect(registrationOf({ ...valid, label: ` ${label} ` })).toMatchObject({ label })
  })

  it('should refuse a tenant or user that identifies nothing as a scope identifier', () => {
    expect(refusal(() => registrationOf({ ...valid, tenantId: '' })).code).toBe(
      'notification.invalid_scope_identifier'
    )
    expect(refusal(() => registrationOf({ ...valid, userId: 'u\u0000' })).code).toBe(
      'notification.invalid_scope_identifier'
    )
  })

  it.each([null, undefined, 'text', 4])('should refuse an input that is %p', (input) => {
    expect(refusal(() => registrationOf(input as never)).code).toBe(
      'notification.invalid_scope_identifier'
    )
  })

  it.each<[string, Record<string, unknown>]>([
    ['a token that is too short', { token: `${PLANTED}short` }],
    ['a token with whitespace', { token: `${PLANTED} token with spaces 0123456789` }],
    ['an ill-formed token', { token: `${PLANTED}\ud800token0123456789` }],
    ['a token that is not a string', { token: objectOf(`${PLANTED}token`) }],
    ['a platform that is not offered', { platform: `${PLANTED}platform` }],
    ['a platform that is not a string', { platform: objectOf(`${PLANTED}platform`) }],
    ['a label that is too long', { label: `${PLANTED}${'x'.repeat(MAX_DEVICE_LABEL_LENGTH)}` }],
    ['a label with a control character', { label: `${PLANTED}\u0001label` }],
    ['an ill-formed label', { label: `${PLANTED}\ud800label` }],
    ['a label that is not a string', { label: objectOf(`${PLANTED}label`) }]
  ])('should not quote %s in its refusal', (_case, change) => {
    const error = refusal(() => registrationOf({ ...valid, ...change }))
    expect(error.code).toBe('notification.push_invalid_device')
    expect(shown(error)).not.toContain(PLANTED)
    expect(shown(error)).not.toContain(TOKEN)
  })
})

describe('unregistrationOf', () => {
  it('should read a deviceId of the length the service issues', () => {
    const deviceId = 'a'.repeat(DEVICE_ID_LENGTH)
    expect(unregistrationOf({ tenantId: 't', userId: 'u', deviceId })).toMatchObject({ deviceId })
    expect(DEVICE_ID_LENGTH).toBe(16)
  })

  it('should read a token', () => {
    expect(unregistrationOf({ tenantId: 't', userId: 'u', token: TOKEN })).toEqual({
      tenantId: 't',
      userId: 'u',
      token: TOKEN
    })
  })

  it('should read a deviceId', () => {
    expect(unregistrationOf({ tenantId: 't', userId: 'u', deviceId: 'a'.repeat(16) })).toEqual({
      tenantId: 't',
      userId: 'u',
      deviceId: 'a'.repeat(16)
    })
  })

  it.each([
    ['both', { token: TOKEN, deviceId: 'a'.repeat(16) }],
    ['neither', {}],
    ['a token of another kind', { token: 5 }],
    ['a short token', { token: 'short' }],
    ['a deviceId that is not 16 hex characters', { deviceId: 'ZZ' }],
    ['a deviceId one character short', { deviceId: 'a'.repeat(15) }],
    ['a deviceId one character long', { deviceId: 'a'.repeat(17) }],
    ['a deviceId with a prefix', { deviceId: `zz${'a'.repeat(16)}` }],
    ['a deviceId with a suffix', { deviceId: `${'a'.repeat(16)}zz` }],
    ['an upper-case deviceId', { deviceId: 'A'.repeat(16) }]
  ])('should refuse %s', (_name, extra) => {
    const error = refusal(() => unregistrationOf({ tenantId: 't', userId: 'u', ...extra }))
    expect(error.code).toBe('notification.push_invalid_device')
  })

  it('should say that exactly one of token or deviceId is required when neither is given', () => {
    const error = refusal(() => unregistrationOf({ tenantId: 't', userId: 'u' }))
    expect(error.message).toContain('exactly one of token or deviceId')
  })

  it('should refuse a tenant or user that identifies nothing as a scope identifier', () => {
    expect(refusal(() => unregistrationOf({ tenantId: '', userId: 'u', token: TOKEN })).code).toBe(
      'notification.invalid_scope_identifier'
    )
    expect(
      refusal(() => unregistrationOf({ tenantId: 't', userId: 'u\u0000', token: TOKEN })).code
    ).toBe('notification.invalid_scope_identifier')
  })

  it('should read each field exactly once, by token and by deviceId', () => {
    const byToken: Record<string, number> = {}
    unregistrationOf(
      withReads(byToken, { tenantId: 't', userId: 'u', token: TOKEN, deviceId: undefined })
    )
    expect(byToken).toEqual({ tenantId: 1, userId: 1, token: 1, deviceId: 1 })
    const byId: Record<string, number> = {}
    unregistrationOf(
      withReads(byId, { tenantId: 't', userId: 'u', token: undefined, deviceId: 'a'.repeat(16) })
    )
    expect(byId).toEqual({ tenantId: 1, userId: 1, token: 1, deviceId: 1 })
  })

  it.each<[string, Record<string, unknown>]>([
    ['a deviceId that is not the issued shape', { deviceId: `${PLANTED}device` }],
    ['a deviceId that is not a string', { deviceId: objectOf(`${PLANTED}device`) }],
    ['a token that is too short', { token: `${PLANTED}short` }],
    ['a token that is not a string', { token: objectOf(`${PLANTED}token`) }],
    ['both a token and a deviceId', { token: `${PLANTED}${TOKEN}`, deviceId: 'a'.repeat(16) }],
    ['neither a token nor a deviceId', {}]
  ])('should not quote %s in its refusal', (_case, change) => {
    const error = refusal(() => unregistrationOf({ tenantId: 't', userId: 'u', ...change }))
    expect(error.code).toBe('notification.push_invalid_device')
    expect(shown(error)).not.toContain(PLANTED)
    expect(shown(error)).not.toContain(TOKEN)
    expect(shown(error)).not.toContain('a'.repeat(16))
  })
})

describe('the words of a refusal', () => {
  const owner = '[PushDeviceService]'
  const unregister = (extra: Record<string, unknown>) => () =>
    unregistrationOf({ tenantId: 't', userId: 'u', ...extra })
  const register = (change: Record<string, unknown>) => () =>
    registrationOf({ ...valid, ...change })

  it.each<[string, () => unknown, string, string, string]>([
    ['a token that is not a string', register({ token: 4 }), 'token', 'must be a string', ''],
    [
      'a token out of range',
      register({ token: 'short' }),
      'token',
      'must be 16 to 256 characters',
      ''
    ],
    [
      'a token with whitespace',
      register({ token: 'planted token 0123456789' }),
      'token',
      'must be well-formed text without whitespace or control characters',
      ''
    ],
    [
      'a token with a control character',
      register({ token: 'planted\u0001token0123456789' }),
      'token',
      'must be well-formed text without whitespace or control characters',
      ''
    ],
    [
      'a platform that is not offered',
      register({ platform: 'windows' }),
      'platform',
      'must be ios, android or web',
      ''
    ],
    ['a label that is not a string', register({ label: 7 }), 'label', 'must be a string', ''],
    ['a blank label', register({ label: ' ' }), 'label', 'must be 1 to 64 characters', ''],
    [
      'a label over the bound',
      register({ label: 'x'.repeat(65) }),
      'label',
      'must be 1 to 64 characters',
      ''
    ],
    [
      'a label with a control character',
      register({ label: 'Pho\u0000ne' }),
      'label',
      'must be well-formed text without control characters',
      ''
    ],
    [
      'both a token and a deviceId',
      unregister({ token: TOKEN, deviceId: 'a'.repeat(16) }),
      'token',
      'exactly one of token or deviceId is required',
      ''
    ],
    [
      'neither a token nor a deviceId',
      unregister({}),
      'token',
      'exactly one of token or deviceId is required',
      ''
    ],
    [
      'a deviceId that is not the issued shape',
      unregister({ deviceId: 'ZZ' }),
      'deviceId',
      'must be a device id as read',
      ''
    ],
    [
      'a token that is not a string when unregistering',
      unregister({ token: 5 }),
      'token',
      'must be a string',
      ''
    ],
    [
      'a tenant that is blank',
      register({ tenantId: '' }),
      'tenantId',
      'empty or whitespace-only',
      'S'
    ],
    ['a user that is blank', register({ userId: '' }), 'userId', 'empty or whitespace-only', 'S'],
    [
      'a tenant that is blank when unregistering',
      unregister({ tenantId: '' }),
      'tenantId',
      'empty or whitespace-only',
      'S'
    ],
    [
      'a user that is blank when unregistering',
      unregister({ userId: '' }),
      'userId',
      'empty or whitespace-only',
      'S'
    ],
    ['an input that is not an object', () => registrationOf(4), 'input', 'expected an object', 'S'],
    [
      'an input that is not an object when unregistering',
      () => unregistrationOf(null),
      'input',
      'expected an object',
      'S'
    ]
  ])('should say, for %s, which parameter and why', (_case, call, parameter, reason, scope) => {
    const error = refusal(call)
    expect(error.message).toBe(`${owner} ${parameter} ${reason}`)
    expect(error.getResponse()).toMatchObject({
      error: { details: { boundary: 'PushDeviceService', parameter, reason } }
    })
    expect(error.code).toBe(
      scope === 'S' ? 'notification.invalid_scope_identifier' : 'notification.push_invalid_device'
    )
  })
})
