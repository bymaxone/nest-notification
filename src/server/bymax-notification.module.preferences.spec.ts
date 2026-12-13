/**
 * @fileoverview Holds the wiring of `preferences`: both registration forms register the service and
 * its store, with and without the option.
 * @layer infrastructure
 */

import { Test } from '@nestjs/testing'

import { BYMAX_NOTIFICATION_PREFERENCE_STORE } from './bymax-notification.constants'
import { BymaxNotificationModule } from './bymax-notification.module'
import { NotificationException } from './errors/notification-exception'
import type { BymaxNotificationModuleOptions } from './interfaces/notification-module-options.interface'
import { InMemoryNotificationPreferenceStore } from './preferences/in-memory-preference.store'
import { NotificationPreferencesService } from './preferences/notification-preferences.service'

const events = [{ key: 'comment.created', channels: ['email' as const], defaults: {} }]
const ASK = { tenantId: 't', userId: 'u', event: 'comment.created', channel: 'email' as const }

const push = {
  provider: {
    name: 'push',
    isConfigured: () => true,
    send: async () => ({ results: [] })
  }
}

type Form = (
  options: BymaxNotificationModuleOptions
) => ReturnType<typeof BymaxNotificationModule.forRoot>

const FORMS: Array<[string, Form]> = [
  ['forRoot', (options) => BymaxNotificationModule.forRoot(options)],
  ['forRootAsync', (options) => BymaxNotificationModule.forRootAsync({ useFactory: () => options })]
]

describe.each(FORMS)('preferences registration with %s', (_label, register) => {
  const compile = (options: BymaxNotificationModuleOptions) =>
    Test.createTestingModule({ imports: [register({ push, ...options })] }).compile()

  it('registers the service over a configured store instance', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    const moduleRef = await compile({ preferences: { store, events } })

    expect(moduleRef.get(BYMAX_NOTIFICATION_PREFERENCE_STORE)).toBe(store)
    await expect(moduleRef.get(NotificationPreferencesService).isAllowed(ASK)).resolves.toBe(true)
  })

  it('instantiates a store class', async () => {
    const moduleRef = await compile({
      preferences: { store: InMemoryNotificationPreferenceStore, events }
    })

    expect(moduleRef.get(BYMAX_NOTIFICATION_PREFERENCE_STORE)).toBeInstanceOf(
      InMemoryNotificationPreferenceStore
    )
  })

  it('registers a service that refuses without the option', async () => {
    const moduleRef = await compile({})

    await expect(
      moduleRef.get(NotificationPreferencesService).isAllowed(ASK)
    ).rejects.toBeInstanceOf(NotificationException)
  })

  it('refuses a null section instead of reading it as absent', async () => {
    await expect(async () => compile({ preferences: null as never })).rejects.toThrow('preferences')
  })
})
