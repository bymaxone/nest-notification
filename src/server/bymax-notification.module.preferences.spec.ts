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
import { InMemoryOtpStorage } from './providers/in-memory-otp.storage'
import { baseInput, makeProvider, makeRenderer } from './services/__tests__/email-service.fixtures'
import { EmailService } from './services/email.service'
import { OtpService } from './services/otp.service'
import { PushService } from './services/push.service'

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

  it('refuses the email and the push a user switched off', async () => {
    const mail = makeProvider()
    const devices = jest.fn(async () => ({ results: [] }))
    const moduleRef = await compile({
      email: { provider: mail, defaultFrom: 'noreply@example.com' },
      push: { provider: { ...push.provider, send: devices } },
      preferences: {
        store: InMemoryNotificationPreferenceStore,
        events: [{ key: 'comment.created', channels: ['email', 'push'], defaults: {} }]
      }
    })
    await moduleRef.get(NotificationPreferencesService).update({
      tenantId: 't',
      userId: 'u',
      changes: [
        { event: 'comment.created', channel: 'email', isEnabled: false },
        { event: 'comment.created', channel: 'push', isEnabled: false }
      ]
    })
    const preference = { userId: 'u', event: 'comment.created' }

    await expect(
      moduleRef.get(EmailService).send({ ...baseInput, tenantId: 't', preference })
    ).resolves.toStrictEqual({ messageId: '', isSkipped: true })
    await expect(
      moduleRef
        .get(PushService)
        .send({ tenantId: 't', tokens: 'device', title: 'T', body: 'B', preference })
    ).resolves.toStrictEqual({ results: [], isSkipped: true })
    expect(mail.send).not.toHaveBeenCalled()
    expect(devices).not.toHaveBeenCalled()
  })

  it('sends an emailed code to a user who switched the email channel off', async () => {
    const mail = makeProvider()
    const moduleRef = await compile({
      email: {
        provider: mail,
        defaultFrom: 'noreply@example.com',
        templateRenderer: makeRenderer()
      },
      otp: { storage: new InMemoryOtpStorage() },
      preferences: { store: InMemoryNotificationPreferenceStore, events }
    })
    await moduleRef.get(NotificationPreferencesService).update({
      tenantId: 't',
      userId: 'u',
      changes: [{ event: 'comment.created', channel: 'email', isEnabled: false }]
    })

    await moduleRef.get(OtpService).generate({
      tenantId: 't',
      recipient: 'jane@acme.com',
      purpose: 'login',
      userId: 'u',
      deliverVia: 'email'
    })

    expect(mail.send).toHaveBeenCalledTimes(1)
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
