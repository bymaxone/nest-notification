/**
 * @fileoverview Holds the delivery mapping to what an operator may see: which verbs are deliveries
 * and under which result, the recipient hidden again on read, and no message, metadata, message
 * id, user or actor in a record.
 * @layer admin
 */

import type { NotificationLogEntry } from '@bymax-one/nest-notification'

import { maskForRead, toDeliveryRecord, verbsFor } from './admin-delivery'

const entry = (patch: Partial<NotificationLogEntry> = {}): NotificationLogEntry => ({
  timestamp: 1000,
  tenantId: 'acme',
  channel: 'email',
  verb: 'sent',
  recipient: 'jane@acme.com',
  providerName: 'relay',
  ...patch
})

describe('verbsFor', () => {
  it('should answer the sent verbs for sent, the failed verbs for failed, and all for none', () => {
    expect(verbsFor('sent')).toEqual(['sent', 'generated'])
    expect(verbsFor('failed')).toEqual(['failed', 'cooldown_blocked', 'max_attempts_exceeded'])
    expect(verbsFor(undefined)).toEqual([
      'sent',
      'generated',
      'failed',
      'cooldown_blocked',
      'max_attempts_exceeded'
    ])
  })

  it('should answer a fresh list each time so a caller cannot change the next answer', () => {
    verbsFor('sent').push('failed')

    expect(verbsFor('sent')).toEqual(['sent', 'generated'])
  })
})

describe('maskForRead', () => {
  it.each([
    ['email', 'jane@acme.com', 'j***@acme.com'],
    ['email', 'j***@acme.com', 'j***@acme.com'],
    ['email', '***@acme.com', '***@acme.com'],
    ['email', '@acme.com', '***@acme.com'],
    ['email', 'jane@x@acme.com', 'j***@acme.com'],
    ['otp', '+5511999998888', '998888'],
    ['otp', '12345', '12345'],
    ['push', 'devices:3', 'devices:3'],
    ['push', 'device-token-abcdef123456', '123456'],
    ['push', 'devices:x', 'ices:x'],
    ['push', 'devices:12', 'devices:12'],
    ['push', 'devices:1x', 'ces:1x'],
    ['push', 'xdevices:1', 'ices:1'],
    ['email', 'devices:3', 'ices:3'],
    ['otp', 'devices:3', 'ices:3']
  ] as const)('should mask %s %s as %s', (channel, recipient, expected) => {
    expect(maskForRead(channel, recipient)).toBe(expected)
  })

  it('should be idempotent over every shape', () => {
    for (const recipient of ['jane@acme.com', '+5511999998888', 'abc', '']) {
      const once = maskForRead('email', recipient)

      expect(maskForRead('email', once)).toBe(once)
    }
  })

  it('should keep whole code points of the tail', () => {
    expect(maskForRead('otp', '😀😀😀😀😀😀😀')).toBe('😀😀😀😀😀😀')
  })
})

describe('toDeliveryRecord', () => {
  it('should map a sent email to its record whole', () => {
    expect(
      toDeliveryRecord(entry({ purpose: 'welcome', durationMs: 12, deliveryStatus: 250 }), false)
    ).toEqual({
      at: 1000,
      channel: 'email',
      template: 'welcome',
      maskedRecipient: 'j***@acme.com',
      result: 'sent',
      durationMs: 12,
      errorCode: null,
      provider: 'relay',
      deliveryStatus: 250,
      pushReasons: null
    })
  })

  it('should answer null for what the entry does not carry', () => {
    const record = toDeliveryRecord(
      entry({ verb: 'failed', errorCode: 'notification.email_send_failed' }),
      false
    )

    expect(record).toMatchObject({
      template: null,
      durationMs: null,
      deliveryStatus: null,
      errorCode: 'notification.email_send_failed',
      result: 'failed'
    })
  })

  it('should report the failed tokens of a push by reason, from counts only', () => {
    const record = toDeliveryRecord(
      entry({
        channel: 'push',
        recipient: 'devices:4',
        pushReasons: { token_unregistered: 2, rate_limited: 1 }
      }),
      false
    )

    expect(record?.pushReasons).toEqual({ token_unregistered: 2, rate_limited: 1 })
  })

  it.each([
    ['a reason outside the closed set', { 'provider words': 2 }],
    ['a count that is not a whole number', { rate_limited: 1.5 }],
    ['a negative count', { rate_limited: -1 }],
    ['a count of zero', { rate_limited: 0 }],
    ['a count that is text', { rate_limited: '2' }],
    ['a list', ['rate_limited']],
    ['nothing countable', {}]
  ])('should answer no reasons for %s', (_name, reasons) => {
    const record = toDeliveryRecord(
      entry({ channel: 'push', recipient: 'devices:1', pushReasons: reasons as never }),
      false
    )

    expect(record?.pushReasons).toBeNull()
  })

  it('should keep a valid reason and drop an invalid one beside it', () => {
    const record = toDeliveryRecord(
      entry({
        channel: 'push',
        recipient: 'devices:2',
        pushReasons: { credentials: 1, 'provider words': 1 } as never
      }),
      false
    )

    expect(record?.pushReasons).toEqual({ credentials: 1 })
  })

  it('should answer no reasons for an entry of another channel that carries some', () => {
    const record = toDeliveryRecord(entry({ pushReasons: { credentials: 1 } }), false)

    expect(record?.pushReasons).toBeNull()
  })

  it('should carry the tenant on a platform record only', () => {
    expect(toDeliveryRecord(entry(), true)).toHaveProperty('tenantId', 'acme')
    expect(toDeliveryRecord(entry(), false)).not.toHaveProperty('tenantId')
  })

  it.each([
    ['generated', 'otp', 'sent'],
    ['cooldown_blocked', 'otp', 'failed'],
    ['max_attempts_exceeded', 'otp', 'failed'],
    ['sent', 'push', 'sent'],
    ['failed', 'push', 'failed']
  ] as const)('should map %s on %s to %s', (verb, channel, result) => {
    expect(toDeliveryRecord(entry({ verb, channel }), false)?.result).toBe(result)
  })

  it.each([
    ['generated', 'email'],
    ['generated', 'push'],
    ['cooldown_blocked', 'email'],
    ['max_attempts_exceeded', 'push'],
    ['verified', 'otp'],
    ['skipped', 'email'],
    ['sent', 'inbox'],
    ['sent', 'preference'],
    ['sent', 'unknown']
  ] as const)('should leave out %s on %s', (verb, channel) => {
    expect(
      toDeliveryRecord(entry({ verb, channel } as unknown as Partial<NotificationLogEntry>), false)
    ).toBeUndefined()
  })

  it('should never carry a message, metadata, message id, user, actor or the full recipient', () => {
    const record = toDeliveryRecord(
      entry({
        errorMessage: 'SMTP said secret-message',
        metadata: { tokens: 3, secret: 'secret-metadata' },
        messageId: 'secret-message-id',
        userId: 'secret-user',
        actor: { type: 'user', id: 'secret-actor' } as never,
        target: 'secret-target',
        details: { x: 'secret-details' }
      }),
      false
    )

    const text = JSON.stringify(record)
    for (const secret of ['secret-', 'jane@acme.com', 'SMTP said']) {
      expect(text).not.toContain(secret)
    }
  })
})
