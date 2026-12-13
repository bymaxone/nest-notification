/**
 * @fileoverview Holds that a write of `NotificationPreferencesService` keeps the stored choices its
 * catalogue cannot change: an event or a channel it does not know, and a locked pair.
 * @layer test
 */

import { resolveOptions } from '../config/resolved-options'
import type {
  NotificationEventDefinition,
  PreferenceChange
} from '../interfaces/notification-preferences.interface'

import { InMemoryNotificationPreferenceStore } from './in-memory-preference.store'
import { NotificationPreferencesService } from './notification-preferences.service'

const SCOPE = { tenantId: 't1', userId: 'u1' }

const KNOWN: NotificationEventDefinition = { key: 'x', channels: ['email', 'push'], defaults: {} }
const ADDED: NotificationEventDefinition = { key: 'e', channels: ['email'], defaults: {} }

const OFF_E: PreferenceChange = { event: 'e', channel: 'email', isEnabled: false }
const OFF_X_PUSH: PreferenceChange = { event: 'x', channel: 'push', isEnabled: false }
const OFF_X_EMAIL: PreferenceChange = { event: 'x', channel: 'email', isEnabled: false }

/** One instance of the application, with its own catalogue over the shared store. */
function instance(
  store: InMemoryNotificationPreferenceStore,
  events: NotificationEventDefinition[]
): NotificationPreferencesService {
  const sink = { name: 'sink', create: jest.fn(async (): Promise<void> => undefined) }
  const resolved = resolveOptions({
    preferences: { events, store: store as never },
    audit: { repository: sink, swallowErrors: true }
  })
  return new NotificationPreferencesService(resolved, sink, store)
}

/** A store whose row holds `count` events no catalogue here knows. */
async function storeHolding(count: number): Promise<InMemoryNotificationPreferenceStore> {
  const store = new InMemoryNotificationPreferenceStore()
  const overrides = Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`old.${String(index)}`, { push: false }])
  )
  await store.set('t1', 'u1', { overrides, updatedAt: 1 }, null)
  return store
}

describe('NotificationPreferencesService writes over a shared row', () => {
  it('keeps the opt-out of an event an older instance does not know', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    const older = instance(store, [KNOWN])
    const newer = instance(store, [KNOWN, ADDED])
    await newer.update({ ...SCOPE, changes: [OFF_E] })

    await older.update({ ...SCOPE, changes: [OFF_X_PUSH] })

    await expect(newer.isAllowed({ ...SCOPE, event: 'e', channel: 'email' })).resolves.toBe(false)
  })

  it('keeps the choice of a locked pair and restores it on unlock', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    const unlocked = instance(store, [KNOWN])
    const locked = instance(store, [{ ...KNOWN, locked: ['email'] }])
    await unlocked.update({ ...SCOPE, changes: [OFF_X_EMAIL] })

    await locked.update({ ...SCOPE, changes: [OFF_X_PUSH] })

    await expect(unlocked.isAllowed({ ...SCOPE, event: 'x', channel: 'email' })).resolves.toBe(
      false
    )
  })

  it('keeps an opt-out made while the default was already off when the default turns on', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    const before = instance(store, [{ ...KNOWN, defaults: { email: false } }])
    const after = instance(store, [KNOWN])

    await before.update({ ...SCOPE, changes: [OFF_X_EMAIL] })

    await expect(after.isAllowed({ ...SCOPE, event: 'x', channel: 'email' })).resolves.toBe(false)
  })

  it('keeps the choice of a channel an older instance does not list', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    const older = instance(store, [{ ...KNOWN, channels: ['push'] }])
    const newer = instance(store, [KNOWN])
    await newer.update({ ...SCOPE, changes: [OFF_X_EMAIL] })

    await older.update({ ...SCOPE, changes: [OFF_X_PUSH] })

    await expect(newer.isAllowed({ ...SCOPE, event: 'x', channel: 'email' })).resolves.toBe(false)
  })

  it('never writes a locked pair, so a full matrix sent while locked keeps the choice', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    const unlocked = instance(store, [KNOWN])
    const locked = instance(store, [{ ...KNOWN, locked: ['email'] }])
    await unlocked.update({ ...SCOPE, changes: [OFF_X_EMAIL] })

    await locked.update({
      ...SCOPE,
      changes: [{ event: 'x', channel: 'email', isEnabled: true }, OFF_X_PUSH]
    })

    await expect(unlocked.isAllowed({ ...SCOPE, event: 'x', channel: 'email' })).resolves.toBe(
      false
    )
  })

  it('removes the choices of an unknown event on reset', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    const older = instance(store, [KNOWN])
    await instance(store, [KNOWN, ADDED]).update({ ...SCOPE, changes: [OFF_E] })

    await older.reset(SCOPE)

    await expect(store.get('t1', 'u1')).resolves.toBeNull()
  })

  it('carries only the boolean choices of the library channels under well-formed keys', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    const overrides = {
      gone: { push: false, sms: false, email: 'no' },
      'Not A Key': { push: false },
      empty: {},
      scalar: 7,
      list: [false]
    }
    await store.set('t1', 'u1', { overrides: overrides as never, updatedAt: 1 }, null)

    await instance(store, [KNOWN]).update({ ...SCOPE, changes: [OFF_X_PUSH] })

    const row = await store.get('t1', 'u1')
    expect(row?.overrides).toEqual({ gone: { push: false }, x: { push: false } })
  })

  it('keeps a choice of an unknown event held behind a getter', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    const overrides = new (class {
      get gone(): object {
        return { email: false }
      }
    })()
    jest
      .spyOn(store, 'get')
      .mockResolvedValue({ overrides: overrides as never, version: 1, updatedAt: 1 })
    const set = jest.spyOn(store, 'set').mockResolvedValue(true)

    await instance(store, [KNOWN]).update({ ...SCOPE, changes: [OFF_X_PUSH] })

    expect(set.mock.calls[0]?.[2].overrides).toEqual({
      gone: { email: false },
      x: { push: false }
    })
  })

  it('writes a row of exactly 400 events', async () => {
    const store = await storeHolding(399)

    await instance(store, [KNOWN]).update({ ...SCOPE, changes: [OFF_X_PUSH] })

    const row = await store.get('t1', 'u1')
    expect(Object.keys(row?.overrides ?? {})).toHaveLength(400)
  })

  it('refuses a row of 401 events and stores nothing', async () => {
    const store = await storeHolding(400)
    const held = await store.get('t1', 'u1')

    const pending = instance(store, [KNOWN]).update({ ...SCOPE, changes: [OFF_X_PUSH] })

    await expect(pending).rejects.toMatchObject({
      response: { error: { code: 'notification.preference_row_full', details: { limit: 400 } } },
      status: 409
    })
    await expect(store.get('t1', 'u1')).resolves.toEqual(held)
  })

  it.each([
    [
      'a class instance with a getter per event',
      (): object =>
        new (class {
          get x(): object {
            return { email: false }
          }
        })()
    ],
    [
      'a non-enumerable own key',
      (): object => Object.defineProperty({}, 'x', { value: { email: false } })
    ]
  ])('keeps a choice a read honours when the store answers %s', async (_, overrides) => {
    const store = new InMemoryNotificationPreferenceStore()
    jest
      .spyOn(store, 'get')
      .mockResolvedValue({ overrides: overrides() as never, version: 1, updatedAt: 1 })
    const set = jest.spyOn(store, 'set').mockResolvedValue(true)

    await instance(store, [KNOWN]).update({ ...SCOPE, changes: [OFF_X_PUSH] })

    expect(set.mock.calls[0]?.[2].overrides).toEqual({ x: { email: false, push: false } })
  })
})
