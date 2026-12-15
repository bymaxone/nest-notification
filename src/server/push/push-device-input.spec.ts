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

describe('registrationOf', () => {
  it('should read the fields once and trim the label', () => {
    expect(registrationOf({ ...valid, label: '  Phone  ' })).toEqual({
      tenantId: 't',
      userId: 'u',
      token: TOKEN,
      platform: 'ios',
      label: 'Phone'
    })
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

  it.each(['planted~token0123456789', 'planted\u0080token0123456789'])(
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

  it('should never carry the value it refused', () => {
    const planted = 'bad token with spaces ' + TOKEN
    const error = refusal(() => registrationOf({ ...valid, token: planted }))
    const everything = JSON.stringify([error.message, error.getResponse()])
    expect(everything).not.toContain(TOKEN)
    expect(everything).toContain('token')
  })
})

describe('unregistrationOf', () => {
  it('should read a deviceId of the length the service issues', () => {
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

  it('should never carry the deviceId or token it refused', () => {
    const error = refusal(() =>
      unregistrationOf({ tenantId: 't', userId: 'u', token: TOKEN, deviceId: 'a'.repeat(16) })
    )
    expect(JSON.stringify([error.message, error.getResponse()])).not.toContain(TOKEN)
  })
})
