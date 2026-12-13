/**
 * @fileoverview Holds the validation of the `preferences` option and its single read.
 * @layer test
 */

import type { PreferencesOptions } from '../interfaces/notification-preferences.interface'
import { snapshotOptions } from '../config/snapshot-options'
import { validateOptions } from '../config/validate-options'

import { InMemoryNotificationPreferenceStore } from './in-memory-preference.store'
import { resolveCatalogue } from './preference-catalogue'

const store = new InMemoryNotificationPreferenceStore()
const event = { key: 'a.b', channels: ['email'], defaults: {} }

const check = (preferences: unknown): void => {
  const options = { push: { provider: {} }, preferences: preferences as PreferencesOptions }
  validateOptions(snapshotOptions(options as never))
}

const withEvent = (patch: object): void => {
  check({ store, events: [{ ...event, ...patch }] })
}

describe('options.preferences validation', () => {
  it('accepts 200 events, the longest key and every channel locked', () => {
    const events = Array.from({ length: 200 }, (_unused, index) => ({
      key: `e${String(index)}`,
      channels: ['email', 'push', 'in_app'],
      defaults: { email: true },
      locked: ['email', 'push', 'in_app']
    }))

    expect(() => check({ store, events })).not.toThrow()
    expect(() => withEvent({ key: 'a'.repeat(64) })).not.toThrow()
    expect(() => withEvent({ key: 'az09_.-' })).not.toThrow()
  })

  it.each([
    ['a null section', null, 'preferences'],
    ['a textual section', 'on', 'preferences'],
    ['no store', { events: [event] }, 'store is required'],
    ['no events', { store }, 'events must hold 1 to 200'],
    ['an empty catalogue', { store, events: [] }, 'events must hold 1 to 200'],
    ['201 events', { store, events: Array.from({ length: 201 }, () => event) }, '1 to 200'],
    ['a repeated key', { store, events: [event, event] }, 'two events with one key'],
    ['a null event', { store, events: [null] }, 'events[0]'],
    ['a textual event', { store, events: ['a.b'] }, 'events[0] must be an object'],
    ['textual events', { store, events: 'a.b' }, 'events must hold 1 to 200']
  ])('refuses %s', (_label, preferences, message) => {
    expect(() => check(preferences)).toThrow(message)
  })

  it.each([
    ['an empty key', { key: '' }, '.key must be'],
    ['a long key', { key: 'a'.repeat(65) }, '.key must be'],
    ['a capital in the key', { key: 'A' }, '.key must be'],
    ['a space in the key', { key: 'a b' }, '.key must be'],
    ['a key that is not a string', { key: 7 }, '.key must be'],
    ['textual channels', { channels: 'email' }, '.channels must be an array'],
    ['no channel', { channels: [] }, 'at least one channel'],
    ['an unknown channel', { channels: ['sms'] }, 'may only hold'],
    ['a repeated channel', { channels: ['email', 'email'] }, 'twice'],
    ['textual locked', { locked: 'email' }, '.locked must be an array'],
    ['null locked', { locked: null }, 'locked'],
    ['an unlisted locked channel', { locked: ['push'] }, 'locked names a channel'],
    ['no defaults', { defaults: undefined }, '.defaults must be an object'],
    ['textual defaults', { defaults: 'on' }, '.defaults must be an object'],
    ['a misspelled channel in defaults', { defaults: { emial: false } }, 'does not list'],
    ['an unlisted channel in defaults', { defaults: { push: false } }, 'does not list'],
    ['a textual default', { defaults: { email: 'false' } }, 'must be a boolean'],
    ['a locked channel off', { locked: ['email'], defaults: { email: false } }, 'locked channel']
  ])('refuses %s', (_label, patch, message) => {
    expect(() => withEvent(patch)).toThrow(message)
  })

  const at = '[BymaxNotificationModule] options.preferences.events[0]'

  it.each([
    ['an unknown channel', { channels: ['sms'] }, '.channels may only hold: email, push, in_app'],
    [
      'an unlisted default',
      { defaults: { push: false } },
      '.defaults names a channel the event does not list'
    ],
    ['a textual default', { defaults: { email: 'no' } }, '.defaults.email must be a boolean'],
    [
      'a locked default off',
      { locked: ['email'], defaults: { email: false } },
      '.defaults.email is off on a locked channel'
    ]
  ])('names the path of %s', (_label, patch, problem) => {
    expect(() => withEvent(patch)).toThrow(`${at}${problem}`)
  })

  it('copies the locked list and the defaults of an event', () => {
    const locked = ['email']
    const defaults = { email: true }
    const read = snapshotOptions({
      preferences: { store, events: [{ ...event, locked, defaults }] as never }
    })

    locked.push('push')
    defaults.email = false

    expect(read.preferences?.events[0]?.locked).toEqual(['email'])
    expect(read.preferences?.events[0]?.defaults).toEqual({ email: true })
  })

  it('reads a default given as a getter, so it is not taken as absent', () => {
    class Defaults {
      get email(): boolean {
        return false
      }
    }
    const read = snapshotOptions({
      preferences: { store, events: [{ ...event, defaults: new Defaults() } as never] }
    })

    expect(resolveCatalogue(read.preferences?.events ?? []).events[0]?.cells.email).toEqual({
      isAvailable: true,
      isLocked: false,
      defaultValue: false
    })
  })

  it('copies the lists, so a change after registration changes nothing', () => {
    const channels = ['email']
    const events = [{ ...event, channels }]
    const read = snapshotOptions({ preferences: { store, events: events as never } })

    channels.push('push')
    events.push({ ...event, key: 'c', channels })

    expect(read.preferences?.events).toEqual([{ key: 'a.b', channels: ['email'], defaults: {} }])
  })

  it('takes the store as it was given', () => {
    const read = snapshotOptions({ preferences: { store, events: [event] as never } })

    expect(read.preferences?.store).toBe(store)
  })
})
