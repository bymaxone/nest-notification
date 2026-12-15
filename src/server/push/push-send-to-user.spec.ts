/**
 * @fileoverview `PushService.sendToUser`: sends to a user's devices, prunes the unregistered ones,
 * and never lets a device token out.
 * @layer test
 */

import { inspect } from 'node:util'

import { Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { BymaxNotificationModule } from '../bymax-notification.module'
import type { IPushProvider, PushSendOptions } from '../interfaces/push-provider.interface'
import { PushService } from '../services/push.service'
import { loggedEvent, loggedText } from '../__tests__/logged'

import { InMemoryNotificationPreferenceStore } from '../preferences/in-memory-preference.store'

import { InMemoryPushDeviceStore } from './in-memory-push-device.store'
import {
  MESSAGE,
  REASONS,
  Rig,
  fakeProvider,
  SCOPE,
  SECRET,
  TOKEN_A,
  TOKEN_B,
  TOKEN_C,
  device,
  rig
} from './__tests__/send-to-user.rig'

const everything = (value: unknown): string => inspect(value, { depth: 12, showHidden: true })

afterEach(() => {
  jest.restoreAllMocks()
})

describe('PushService.sendToUser registration', () => {
  it('reads the devices of the registry when the module is built by forRootAsync', async () => {
    const store = new InMemoryPushDeviceStore()
    await store.upsert(device(TOKEN_A), 10)
    const sent: PushSendOptions[] = []
    const provider: IPushProvider = {
      name: 'fake',
      isConfigured: () => true,
      send: async (message) => {
        sent.push(message)
        return { results: [{ token: TOKEN_A, messageId: 'm' }] } as never
      }
    }
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          useFactory: () => ({ push: { provider, devices: { store, idSecret: SECRET } } })
        })
      ]
    }).compile()

    const result = await moduleRef.get(PushService).sendToUser({ ...SCOPE, ...MESSAGE })

    expect(result).toStrictEqual({ devices: 1, accepted: 1, removed: 0, failures: {} })
    expect(sent).toHaveLength(1)
  })

  it('refuses a user send from forRootAsync without push.devices', async () => {
    const provider: IPushProvider = {
      name: 'fake',
      isConfigured: () => true,
      send: async () => ({ results: [] }) as never
    }
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({ useFactory: () => ({ push: { provider } }) })
      ]
    }).compile()

    await expect(
      moduleRef.get(PushService).sendToUser({ ...SCOPE, ...MESSAGE })
    ).rejects.toMatchObject({ code: 'notification.push_devices_not_configured' })
  })
})

describe('PushService.sendToUser', () => {
  it('sends once to every device of the user and tallies the answer', async () => {
    const { push, sent } = await rig({ reasons: { [TOKEN_B]: 'rate_limited', [TOKEN_C]: 'error' } })

    const result = await push.sendToUser({ ...SCOPE, ...MESSAGE })

    expect(sent).toHaveLength(1)
    expect([sent[0]?.tokens].flat().sort()).toEqual([TOKEN_A, TOKEN_B, TOKEN_C])
    expect(result).toStrictEqual({
      devices: 3,
      accepted: 1,
      removed: 0,
      failures: { rate_limited: 1, unknown: 1 }
    })
  })

  it('records one entry of the send, with the category as purpose and the user', async () => {
    const { push, audit } = await rig()

    await push.sendToUser({ ...SCOPE, ...MESSAGE, category: 'order.shipped' })

    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({
      channel: 'push',
      verb: 'sent',
      purpose: 'order.shipped',
      userId: 'u',
      recipient: 'devices:3',
      metadata: { tokens: 3, failed: 0 }
    })
  })

  it('records no purpose when no category is given', async () => {
    const { push, audit } = await rig()

    await push.sendToUser({ ...SCOPE, ...MESSAGE })

    expect(audit[0]).not.toHaveProperty('purpose')
  })

  it.each(REASONS)(
    'on %s, removes the device only when it is token_unregistered',
    async (reason) => {
      const { push, store } = await rig({ reasons: { [TOKEN_B]: reason } })

      const result = await push.sendToUser({ ...SCOPE, ...MESSAGE })

      const expected = reason === 'token_unregistered' ? 1 : 0
      expect(result.removed).toBe(expected)
      expect(await store.countByUser('t', 'u')).toBe(3 - expected)
    }
  )

  it('removes every unregistered device in one call and records each by its id', async () => {
    const { push, store, audit } = await rig({
      reasons: { [TOKEN_A]: 'token_unregistered', [TOKEN_C]: 'token_unregistered' }
    })
    const removeMany = jest.spyOn(store, 'removeMany')

    const result = await push.sendToUser({ ...SCOPE, ...MESSAGE })

    expect(removeMany).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ devices: 3, accepted: 1, removed: 2 })
    const removed = audit.filter((entry) => entry.verb === 'push_device_unregistered')
    expect(removed).toHaveLength(2)
    expect(removed[0]).toMatchObject({
      action: 'notification.push_device.unregistered',
      outcome: 'succeeded',
      details: { reason: 'token_unregistered', source: 'send' },
      userId: 'u'
    })
    expect(removed.map((entry) => entry.target)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^[0-9a-f]{16}$/)])
    )
  })

  it('answers zeros and calls no provider when the user has no device', async () => {
    const { push, sent, audit } = await rig()
    await push.sendToUser({ tenantId: 't', userId: 'nobody', ...MESSAGE }).then((result) => {
      expect(result).toStrictEqual({ devices: 0, accepted: 0, removed: 0, failures: {} })
    })

    expect(sent).toHaveLength(0)
    expect(audit).toHaveLength(0)
  })

  it('still refuses a bad message for a user with no device', async () => {
    const { push } = await rig()

    await expect(
      push.sendToUser({ tenantId: 't', userId: 'nobody', title: 7 as never, body: 'x' })
    ).rejects.toMatchObject({ code: 'notification.invalid_scope_identifier' })
  })

  it('records no removal entry when the store reports that it removed none', async () => {
    const { push, store, audit } = await rig({ reasons: { [TOKEN_A]: 'token_unregistered' } })
    jest.spyOn(store, 'removeMany').mockResolvedValue(0)

    const result = await push.sendToUser({ ...SCOPE, ...MESSAGE })

    expect(result).toMatchObject({ removed: 0, failures: { token_unregistered: 1 } })
    expect(audit.filter((entry) => entry.verb === 'push_device_unregistered')).toHaveLength(0)
  })

  it('records no removal entry when the store removed fewer devices than were reported', async () => {
    const { push, store, audit } = await rig({
      reasons: { [TOKEN_A]: 'token_unregistered', [TOKEN_C]: 'token_unregistered' }
    })
    jest.spyOn(store, 'removeMany').mockResolvedValue(1)

    const result = await push.sendToUser({ ...SCOPE, ...MESSAGE })

    expect(result).toMatchObject({ removed: 1, failures: { token_unregistered: 2 } })
    expect(audit.filter((entry) => entry.verb === 'push_device_unregistered')).toHaveLength(0)
  })

  it('records no removal entry when the store reports more removals than devices', async () => {
    const { push, store, audit } = await rig({ reasons: { [TOKEN_A]: 'token_unregistered' } })
    jest.spyOn(store, 'removeMany').mockResolvedValue(2)

    await push.sendToUser({ ...SCOPE, ...MESSAGE })

    expect(audit.filter((entry) => entry.verb === 'push_device_unregistered')).toHaveLength(0)
  })

  it('treats a count above the reported devices as a failed prune', async () => {
    const { push, store, audit } = await rig({ reasons: { [TOKEN_A]: 'token_unregistered' } })
    jest.spyOn(store, 'removeMany').mockResolvedValue(1000)

    const result = await push.sendToUser({ ...SCOPE, ...MESSAGE })

    expect(result).toMatchObject({ removed: 0, failures: { token_unregistered: 1 } })
    expect(audit.filter((entry) => entry.verb === 'push_device_unregistered')).toHaveLength(0)
  })

  it.each(['tenantId', 'userId'])('refuses a %s longer than 128 characters', async (field) => {
    const { push, sent } = await rig()

    await expect(
      push.sendToUser({ ...SCOPE, ...MESSAGE, [field]: 'x'.repeat(129) })
    ).rejects.toMatchObject({ code: 'notification.invalid_scope_identifier' })
    expect(sent).toHaveLength(0)
  })

  it('accepts a tenantId and a userId of exactly 128 characters', async () => {
    const { push } = await rig()

    await expect(
      push.sendToUser({ ...MESSAGE, tenantId: 'x'.repeat(128), userId: 'y'.repeat(128) })
    ).resolves.toMatchObject({ devices: 0 })
  })

  it('records the category as the purpose of the failed entry of a provider failure', async () => {
    const { push, audit } = await rig({ throws: true })

    await expect(
      push.sendToUser({ ...SCOPE, ...MESSAGE, category: 'order.shipped' })
    ).rejects.toMatchObject({ code: 'notification.push_send_failed' })

    expect(audit.filter((entry) => entry.verb === 'failed')).toEqual([
      expect.objectContaining({ purpose: 'order.shipped', userId: 'u' })
    ])
  })

  it('rethrows a provider failure and removes nothing', async () => {
    const { push, store } = await rig({ throws: true })

    await expect(push.sendToUser({ ...SCOPE, ...MESSAGE })).rejects.toMatchObject({
      code: 'notification.push_send_failed'
    })
    expect(await store.countByUser('t', 'u')).toBe(3)
  })

  it('warns and reports none removed when the store cannot remove, and still resolves', async () => {
    const store = new InMemoryPushDeviceStore()
    jest.spyOn(store, 'removeMany').mockRejectedValue(new Error(`store said ${TOKEN_A}`))
    const { push, warn, audit } = await rig({ store, reasons: { [TOKEN_A]: 'token_unregistered' } })

    const result = await push.sendToUser({ ...SCOPE, ...MESSAGE })

    expect(result).toMatchObject({ devices: 3, accepted: 2, removed: 0 })
    const lines = warn.mock.calls.filter(
      (call) => loggedEvent(call) === 'NOTIFICATION_PUSH_PRUNE_FAILED'
    )
    expect(lines).toHaveLength(1)
    expect(lines[0]?.[0]).toMatchObject({ tokens: 1 })
    expect(audit.some((entry) => entry.verb === 'push_device_unregistered')).toBe(false)
  })

  it.each([
    ['a wrong count', 'many'],
    ['a negative count', -1]
  ])('treats %s from the store as a failed prune', async (_title, answer) => {
    const store = new InMemoryPushDeviceStore()
    jest.spyOn(store, 'removeMany').mockResolvedValue(answer as never)
    const { push } = await rig({ store, reasons: { [TOKEN_A]: 'token_unregistered' } })

    await expect(push.sendToUser({ ...SCOPE, ...MESSAGE })).resolves.toMatchObject({ removed: 0 })
  })

  it('does not fail the send when the entry of a removal is not written', async () => {
    const { push } = await rig({
      reasons: { [TOKEN_A]: 'token_unregistered' },
      auditFails: (entry) => entry.verb === 'push_device_unregistered'
    })

    await expect(push.sendToUser({ ...SCOPE, ...MESSAGE })).resolves.toMatchObject({ removed: 1 })
  })

  it('answers a send the provider accepted although the sink that records a removal changes the realm', async () => {
    const { push, warn, sent } = await rig({
      plantsAtRemoval: true,
      reasons: { [TOKEN_B]: 'token_unregistered' }
    })

    try {
      await expect(push.sendToUser({ ...SCOPE, ...MESSAGE })).resolves.toMatchObject({
        devices: 3,
        accepted: 2,
        removed: 1
      })
    } finally {
      Reflect.deleteProperty(Object.prototype, 'plantedByAudit')
    }
    expect(sent).toHaveLength(1)
    expect(warn).toHaveBeenCalled()
  })

  it('refuses without the registry before it audits or sends', async () => {
    const { push, audit, sent } = await rig({ devices: false })

    await expect(push.sendToUser({ ...SCOPE, ...MESSAGE })).rejects.toMatchObject({
      code: 'notification.push_devices_not_configured'
    })
    expect(audit).toHaveLength(0)
    expect(sent).toHaveLength(0)
  })

  it('answers a send the provider accepted although its answer changes the realm as it is read', async () => {
    const { push, sent } = await rig({ plants: true, reasons: { [TOKEN_B]: 'token_unregistered' } })

    try {
      await expect(push.sendToUser({ ...SCOPE, ...MESSAGE })).resolves.toMatchObject({
        devices: 3,
        accepted: 2
      })
    } finally {
      Reflect.deleteProperty(Object.prototype, 'plantedByProvider')
    }
    expect(sent).toHaveLength(1)
  })

  it('does not change what send does without the registry', async () => {
    const { push, sent } = await rig({ devices: false })

    await expect(
      push.send({ tenantId: 't', tokens: [TOKEN_A], ...MESSAGE })
    ).resolves.toMatchObject({ results: [{ token: TOKEN_A }] })
    expect(sent).toHaveLength(1)
  })

  it.each([
    ['an input that is not an object', null],
    ['a blank tenant', { ...SCOPE, tenantId: ' ', ...MESSAGE }],
    ['a blank user', { ...SCOPE, userId: '', ...MESSAGE }],
    ['a category with a capital', { ...SCOPE, ...MESSAGE, category: 'Order' }],
    ['an empty category', { ...SCOPE, ...MESSAGE, category: '' }],
    ['a category of 65 characters', { ...SCOPE, ...MESSAGE, category: 'a'.repeat(65) }],
    ['a category that is not text', { ...SCOPE, ...MESSAGE, category: 7 }]
  ])('refuses %s before it reads or sends', async (_title, input) => {
    const { push, sent, store } = await rig()
    const list = jest.spyOn(store, 'listByUser')

    await expect(push.sendToUser(input as never)).rejects.toMatchObject({
      code: 'notification.invalid_scope_identifier'
    })
    expect(list).not.toHaveBeenCalled()
    expect(sent).toHaveLength(0)
  })

  it('accepts a category of 64 characters of the allowed set', async () => {
    const { push, audit } = await rig()
    const category = 'a0_.-'.repeat(12) + 'abcd'

    await push.sendToUser({ ...SCOPE, ...MESSAGE, category })

    expect(audit[0]).toMatchObject({ purpose: category })
  })

  it('reports the store as unavailable when it cannot list, and sends nothing', async () => {
    const store = new InMemoryPushDeviceStore()
    jest.spyOn(store, 'listByUser').mockRejectedValue(new Error(`store said ${TOKEN_A}`))
    const { push, sent } = await rig({ store })

    const failure = await push.sendToUser({ ...SCOPE, ...MESSAGE }).catch((error: unknown) => error)

    expect(failure).toMatchObject({ code: 'notification.push_device_store_unavailable' })
    expect(everything(failure)).not.toContain(TOKEN_A)
    expect(sent).toHaveLength(0)
  })

  it('reports the store as unavailable when it answers something that is not a device list', async () => {
    const store = new InMemoryPushDeviceStore()
    jest.spyOn(store, 'listByUser').mockResolvedValue([{ token: TOKEN_A }] as never)
    const { push, sent } = await rig({ store })

    await expect(push.sendToUser({ ...SCOPE, ...MESSAGE })).rejects.toMatchObject({
      code: 'notification.push_device_store_unavailable'
    })
    expect(sent).toHaveLength(0)
  })

  describe('with preferences', () => {
    it('answers a refusal as skipped, reads no device and calls no provider', async () => {
      const { push, store, sent, audit } = await rig({ preferences: true })
      const list = jest.spyOn(store, 'listByUser')

      const result = await push.sendToUser({ ...SCOPE, ...MESSAGE, preference: { event: 'news' } })

      expect(result).toStrictEqual({
        devices: 0,
        accepted: 0,
        removed: 0,
        failures: {},
        isSkipped: true
      })
      expect(list).not.toHaveBeenCalled()
      expect(sent).toHaveLength(0)
      expect(audit).toHaveLength(1)
      expect(audit[0]).toMatchObject({ verb: 'skipped', userId: 'u' })
    })

    it('records the category as the purpose of the skipped entry', async () => {
      const { push, audit } = await rig({ preferences: true })

      await push.sendToUser({
        ...SCOPE,
        ...MESSAGE,
        category: 'security',
        preference: { event: 'news' }
      })

      expect(audit[0]).toMatchObject({ verb: 'skipped', purpose: 'security' })
    })

    it('sends when the user allows the event', async () => {
      const { push, sent } = await rig({ preferences: true })

      const result = await push.sendToUser({
        ...SCOPE,
        ...MESSAGE,
        preference: { event: 'alerts' }
      })

      expect(result).toMatchObject({ devices: 3, accepted: 3 })
      expect(result).not.toHaveProperty('isSkipped')
      expect(sent).toHaveLength(1)
    })

    it('refuses a preference that is not an object', async () => {
      const { push } = await rig({ preferences: true })

      await expect(
        push.sendToUser({ ...SCOPE, ...MESSAGE, preference: 'news' as never })
      ).rejects.toMatchObject({
        code: 'notification.invalid_query',
        response: { error: { details: { field: 'preference' } } }
      })
    })
  })

  describe('a planted token', () => {
    const leaks = (rigged: Rig, ...outcomes: unknown[]): string =>
      everything([
        outcomes,
        rigged.audit,
        rigged.warn.mock.calls,
        jest.mocked(Logger.prototype.log).mock?.calls ?? []
      ])

    it.each([TOKEN_A, TOKEN_B, TOKEN_C])(
      'is never in an answer, entry or line of %s',
      async (token) => {
        const rigged = await rig({ reasons: { [token]: 'token_unregistered' } })

        const result = await rigged.push.sendToUser({ ...SCOPE, ...MESSAGE, category: 'x' })

        expect(leaks(rigged, result)).not.toContain('planted-token')
      }
    )

    it('is never in the failure of a provider that throws', async () => {
      const rigged = await rig({ throws: true })

      const failure = await rigged.push
        .sendToUser({ ...SCOPE, ...MESSAGE })
        .catch((e: unknown) => e)

      expect(leaks(rigged, failure)).not.toContain('planted-token')
    })

    it('is never in a refusal by preference', async () => {
      const rigged = await rig({ preferences: true })

      const result = await rigged.push.sendToUser({
        ...SCOPE,
        ...MESSAGE,
        preference: { event: 'news' }
      })

      expect(leaks(rigged, result)).not.toContain('planted-token')
    })

    it('is never in a refusal of the input', async () => {
      const rigged = await rig()

      const failure = await rigged.push
        .sendToUser({ ...SCOPE, ...MESSAGE, category: TOKEN_A.toUpperCase() })
        .catch((e: unknown) => e)

      expect(leaks(rigged, failure).toLowerCase()).not.toContain('planted-token')
    })

    it('is never in the failure of a prune', async () => {
      const store = new InMemoryPushDeviceStore()
      jest.spyOn(store, 'removeMany').mockRejectedValue(new Error(`store said ${TOKEN_A}`))
      const rigged = await rig({ store, reasons: { [TOKEN_A]: 'token_unregistered' } })

      const result = await rigged.push.sendToUser({ ...SCOPE, ...MESSAGE })

      expect(leaks(rigged, result)).not.toContain('planted-token')
    })
  })
})

/** What a refusal of this service names: the boundary, the parameter and the reason. */
const refusal = (parameter: string, reason: string): object => ({
  code: 'notification.invalid_scope_identifier',
  details: { boundary: 'PushService', parameter, reason }
})

describe('PushService.sendToUser refusals', () => {
  it.each([
    ['null', null],
    ['a string', 'user'],
    ['a number', 5]
  ])('names the input as what it refuses when it is %s', async (_title, input) => {
    const { push } = await rig()

    await expect(push.sendToUser(input as never)).rejects.toMatchObject({
      response: { error: expect.objectContaining(refusal('input', 'must be an object')) }
    })
  })

  it.each(['tenantId', 'userId'])('names %s as what it refuses', async (field) => {
    const { push } = await rig()

    await expect(
      push.sendToUser({ ...SCOPE, ...MESSAGE, [field]: 'x'.repeat(129) })
    ).rejects.toMatchObject({
      response: { error: { details: { boundary: 'PushService', parameter: field } } }
    })
  })

  it('names the category as what it refuses, and says what it takes', async () => {
    const { push } = await rig()

    await expect(
      push.sendToUser({ ...SCOPE, ...MESSAGE, category: 'Not A Category' })
    ).rejects.toMatchObject({
      response: {
        error: expect.objectContaining(
          refusal('category', 'must be 1 to 64 characters of a-z, 0-9, _, . and -')
        )
      }
    })
  })

  it.each([
    ['null', null],
    ['a number', 5]
  ])('refuses a preference that is %s as an invalid query', async (_title, preference) => {
    const { push, sent } = await rig({ preferences: true })

    await expect(
      push.sendToUser({ ...SCOPE, ...MESSAGE, preference: preference as never })
    ).rejects.toMatchObject({
      code: 'notification.invalid_query',
      response: { error: { details: { field: 'preference' } } }
    })
    expect(sent).toHaveLength(0)
  })
})

describe('PushService.sendToUser without a preference', () => {
  it('sends when the module has preferences and the call names none', async () => {
    const { push } = await rig({ preferences: true })

    await expect(push.sendToUser({ ...SCOPE, ...MESSAGE })).resolves.toMatchObject({
      devices: 3,
      accepted: 3
    })
  })

  it('does not say the module lacks preferences when the call names none', async () => {
    const { push, warn } = await rig()

    await push.sendToUser({ ...SCOPE, ...MESSAGE })

    expect(
      warn.mock.calls.filter(
        (call) => loggedEvent(call) === 'NOTIFICATION_PREFERENCES_NOT_CONFIGURED'
      )
    ).toHaveLength(0)
  })

  it('asks the store to remove nothing when the provider reported no device unregistered', async () => {
    const { push, store } = await rig()
    const remove = jest.spyOn(store, 'removeMany')

    await push.sendToUser({ ...SCOPE, ...MESSAGE })

    expect(remove).not.toHaveBeenCalled()
  })
})

describe('PushService.sendToUser when host code changes the realm', () => {
  const plant = (): void => {
    Reflect.set(Object.prototype, 'plantedByHost', 1)
  }
  const unplant = (): void => {
    Reflect.deleteProperty(Object.prototype, 'plantedByHost')
  }

  it('refuses a send the preferences refused when the preference store changed the realm', async () => {
    const preferenceStore = new InMemoryNotificationPreferenceStore()
    jest.spyOn(preferenceStore, 'get').mockImplementation(async () => {
      plant()
      return null
    })
    const { push, sent } = await rig({ preferences: true, preferenceStore })

    try {
      await expect(
        push.sendToUser({ ...SCOPE, ...MESSAGE, preference: { event: 'news' } })
      ).rejects.toMatchObject({ code: 'notification.invalid_scope_identifier' })
    } finally {
      unplant()
    }
    expect(sent).toHaveLength(0)
  })

  it('refuses a send to a user with no device when the registry changed the realm', async () => {
    const { push, store, sent } = await rig()
    jest.spyOn(store, 'listByUser').mockImplementation(async () => {
      plant()
      return []
    })

    try {
      await expect(push.sendToUser({ ...SCOPE, ...MESSAGE })).rejects.toMatchObject({
        code: 'notification.invalid_scope_identifier'
      })
    } finally {
      unplant()
    }
    expect(sent).toHaveLength(0)
  })
})

describe('PushService.sendToUser prune failure', () => {
  it('says in the warning that the send is not affected', async () => {
    const store = new InMemoryPushDeviceStore()
    jest.spyOn(store, 'removeMany').mockRejectedValue(new Error('down'))
    const { push, warn } = await rig({ store, reasons: { [TOKEN_A]: 'token_unregistered' } })

    await push.sendToUser({ ...SCOPE, ...MESSAGE })

    const line = warn.mock.calls.find(
      (call) => loggedEvent(call) === 'NOTIFICATION_PUSH_PRUNE_FAILED'
    )
    expect(loggedText(line)).toBe(
      '[PUSH_PRUNE_FAILED] Devices the provider reported unregistered could not be removed; the send is not affected.'
    )
  })
})

describe('PushService.sendToUser on the async path without a registry', () => {
  it('starts and refuses a send, since the module has no device store', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          useFactory: () => ({
            push: { provider: fakeProvider({}, []) },
            audit: { repository: { name: 'recorder', create: async () => undefined } }
          })
        })
      ]
    }).compile()

    await expect(
      moduleRef.get(PushService).sendToUser({ ...SCOPE, ...MESSAGE })
    ).rejects.toMatchObject({
      code: 'notification.push_devices_not_configured'
    })
  })
})
