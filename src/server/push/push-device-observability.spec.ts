/**
 * @fileoverview The device registry through its public services: what the observer is told, and
 * the per-user bound a module gets when it names none.
 * @layer test
 */

import { inspect } from 'node:util'

import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { BYMAX_NOTIFICATION_OBSERVER } from '../bymax-notification.constants'
import { BymaxNotificationModule } from '../bymax-notification.module'
import type { INotificationObserver } from '../interfaces/notification-observer.interface'
import type { IPushProvider } from '../interfaces/push-provider.interface'
import { PushService } from '../services/push.service'

import { InMemoryPushDeviceStore } from './in-memory-push-device.store'
import { PushDeviceService } from './push-device.service'

const SECRET = 'k'.repeat(32)
const TOKEN = 'planted-token-0123456789abcdef'
const provider: IPushProvider = {
  name: 'fake',
  isConfigured: () => true,
  send: async (message) => ({
    results: [message.tokens].flat().map((token) => ({ token, messageId: 'm' }))
  }),
  fetchReceipts: async () => []
}

const boot = async (observer: INotificationObserver, maxDevicesPerUser?: number) => {
  @Global()
  @Module({
    providers: [{ provide: BYMAX_NOTIFICATION_OBSERVER, useValue: observer }],
    exports: [BYMAX_NOTIFICATION_OBSERVER]
  })
  class ObserverModule {}

  const store = new InMemoryPushDeviceStore()
  const moduleRef = await Test.createTestingModule({
    imports: [
      ObserverModule,
      BymaxNotificationModule.forRoot({
        push: {
          provider,
          devices: {
            store,
            idSecret: SECRET,
            ...(maxDevicesPerUser === undefined ? {} : { maxDevicesPerUser })
          }
        }
      })
    ]
  }).compile()
  return { devices: moduleRef.get(PushDeviceService), push: moduleRef.get(PushService), store }
}

describe('push device registry observability', () => {
  it('should hand the observer no token, from a registration to a send to the user', async () => {
    const told: unknown[] = []
    const observer: INotificationObserver = {
      onSend: (event) => told.push(event),
      span: async (name, attributes, run) => {
        told.push({ name, attributes })
        return run()
      }
    }
    const { devices, push } = await boot(observer)
    const scope = { tenantId: 't', userId: 'u' }

    await devices.register({ ...scope, token: TOKEN, platform: 'android' })
    await push.sendToUser({ ...scope, title: 'Hello', body: 'World' })
    await devices.unregister({ ...scope, token: TOKEN })

    expect(told).toContainEqual(expect.objectContaining({ channel: 'push', outcome: 'sent' }))
    expect(told).toContainEqual(expect.objectContaining({ name: 'notification.send' }))
    expect(`${JSON.stringify(told)}${inspect(told, { depth: 8 })}`).not.toContain(TOKEN)
  })

  it('should keep ten devices per user when the module names no bound, dropping the least recently seen', async () => {
    jest.useFakeTimers({ now: 1_000_000, doNotFake: ['nextTick', 'setImmediate'] })
    try {
      const { devices, store } = await boot({})
      const scope = { tenantId: 't', userId: 'u' }
      const tokens = Array.from(
        { length: 11 },
        (_, index) => `device-token-${String(index).padStart(4, '0')}-abcdef`
      )
      for (const token of tokens) {
        jest.setSystemTime(Date.now() + 1000)
        await devices.register({ ...scope, token, platform: 'ios' })
      }

      const held = (await store.listByUser('t', 'u')).map((device) => device.token)

      expect(held).toHaveLength(10)
      expect(held).not.toContain(tokens[0])
      expect(held).toContain(tokens[10])
    } finally {
      jest.useRealTimers()
    }
  })
})
