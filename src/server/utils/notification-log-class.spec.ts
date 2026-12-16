/**
 * @fileoverview Specs for the verb-to-class table of audit entries.
 * @layer domain
 */

import type {
  NotificationLogChannel,
  NotificationLogEntry,
  NotificationLogVerb
} from '../interfaces/notification-log-repository.interface'
import { NOTIFICATION_LOG_VERB_CLASS, classOfEntry } from './notification-log-class'

const ALL_VERBS: NotificationLogVerb[] = [
  'sent',
  'generated',
  'verified',
  'failed',
  'cooldown_blocked',
  'max_attempts_exceeded',
  'skipped',
  'preferences_changed',
  'inbox_published',
  'inbox_read',
  'inbox_all_read',
  'push_device_registered',
  'push_device_unregistered'
]

const CHANNELS: NotificationLogChannel[] = ['email', 'otp', 'sms', 'push', 'in_app']

function entry(verb: NotificationLogVerb, channel: NotificationLogChannel): NotificationLogEntry {
  return { timestamp: 1, tenantId: 't', channel, verb, recipient: 'r', providerName: 'p' }
}

describe('NOTIFICATION_LOG_VERB_CLASS', () => {
  it('classifies exactly the verbs of the union, no more and no fewer', () => {
    expect(Object.keys(NOTIFICATION_LOG_VERB_CLASS).sort()).toEqual([...ALL_VERBS].sort())
  })

  it.each([
    ['sent', 'delivery'],
    ['generated', 'delivery'],
    ['verified', 'delivery'],
    ['failed', 'delivery'],
    ['cooldown_blocked', 'delivery'],
    ['max_attempts_exceeded', 'delivery'],
    ['skipped', 'delivery'],
    ['preferences_changed', 'activity'],
    ['inbox_published', 'activity'],
    ['inbox_read', 'activity'],
    ['inbox_all_read', 'activity'],
    ['push_device_registered', 'activity'],
    ['push_device_unregistered', 'activity']
  ] as const)('puts %s in the %s class', (verb, expected) => {
    expect(NOTIFICATION_LOG_VERB_CLASS[verb]).toBe(expected)
  })
})

describe('classOfEntry', () => {
  it('follows the verb for a delivery channel', () => {
    expect(classOfEntry(entry('sent', 'email'))).toBe('delivery')
    expect(classOfEntry(entry('push_device_registered', 'push'))).toBe('activity')
  })

  it.each(ALL_VERBS)('never calls an in_app entry with verb %s a delivery', (verb) => {
    expect(classOfEntry(entry(verb, 'in_app'))).toBe('activity')
  })

  it.each(CHANNELS)('answers for every channel (%s)', (channel) => {
    expect(['delivery', 'activity']).toContain(classOfEntry(entry('sent', channel)))
  })
})
