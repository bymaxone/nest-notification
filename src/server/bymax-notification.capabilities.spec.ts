/**
 * @fileoverview Holds the capability contribution of this package: the closed list of names, what
 * each flag reads, which names are public, and the drift of the locally declared contract against the
 * real one of `@bymax-one/nest-core`, which only the tests depend on.
 * @layer infrastructure
 */

import 'reflect-metadata'

import fs from 'node:fs'

import { BymaxCoreModule } from '@bymax-one/nest-core'
import {
  BYMAX_CAPABILITY_CONTRACT_VERSION,
  BymaxCapabilityContributor,
  CapabilitiesService
} from '@bymax-one/nest-core/capabilities'
import type {
  CapabilityContribution,
  ICapabilityContributor
} from '@bymax-one/nest-core/capabilities'
import { Injectable, Module } from '@nestjs/common'
import type { DynamicModule, INestApplicationContext, Type } from '@nestjs/common'
import { ModulesContainer, NestFactory } from '@nestjs/core'
import { Test } from '@nestjs/testing'

import { version } from '../../package.json'
import {
  BYMAX_NOTIFICATION_CAPABILITIES,
  NotificationCapabilitiesContributor
} from './bymax-notification.capabilities'
import type {
  NotificationCapabilityContribution,
  NotificationCapabilityContributor
} from './bymax-notification.capabilities'
import { BymaxNotificationModule } from './bymax-notification.module'
import type { BymaxNotificationModuleOptions } from './interfaces/notification-module-options.interface'
import { InMemoryInboxStore } from './inbox/in-memory-inbox.store'
import { InMemoryNotificationPreferenceStore } from './preferences/in-memory-preference.store'
import type { INotificationLogRepository } from './interfaces/notification-log-repository.interface'
import { InMemoryNotificationLogRepository } from './providers/in-memory-notification-log.repository'
import { NoOpNotificationLogRepository } from './providers/no-op-notification-log.repository'
import { InMemoryOtpStorage } from './providers/in-memory-otp.storage'
import { InMemoryPushDeviceStore } from './push/in-memory-push-device.store'
import { makeProvider } from './services/__tests__/email-service.fixtures'

/** `true` when each type is assignable to the other and both list the same members. */
type SameShape<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? [keyof A] extends [keyof B]
      ? [keyof B] extends [keyof A]
        ? true
        : false
      : false
    : false
  : false

/** Compiles only while the local types and the real ones describe the same shapes. */
const SAME_SHAPES: [
  SameShape<NotificationCapabilityContribution, CapabilityContribution>,
  SameShape<
    NotificationCapabilityContribution['capabilities'][number],
    CapabilityContribution['capabilities'][number]
  >,
  SameShape<NotificationCapabilityContributor, ICapabilityContributor>
] = [true, true, true]

const PUSH = {
  name: 'push',
  isConfigured: () => true,
  send: async (): Promise<{ results: [] }> => ({ results: [] })
}

const EVENTS = [{ key: 'comment.created', channels: ['email' as const], defaults: {} }]

/** Every feature of the package configured. */
const EVERYTHING: BymaxNotificationModuleOptions = {
  email: { provider: makeProvider(), defaultFrom: 'noreply@example.test' },
  otp: { storage: new InMemoryOtpStorage() },
  push: {
    provider: PUSH,
    devices: { store: new InMemoryPushDeviceStore(), idSecret: 'k'.repeat(32) }
  },
  audit: { repository: new InMemoryNotificationLogRepository() },
  inbox: { store: new InMemoryInboxStore() },
  preferences: { store: new InMemoryNotificationPreferenceStore(), events: EVENTS }
}

/** The smallest valid configuration: one delivery channel, nothing else. */
const PUSH_ONLY: BymaxNotificationModuleOptions = { push: { provider: PUSH } }

/** The same, with the email channel as the one delivery channel. */
const EMAIL_ONLY: BymaxNotificationModuleOptions = {
  email: { provider: makeProvider(), defaultFrom: 'noreply@example.test' }
}

const FORMS: Array<[string, (options: BymaxNotificationModuleOptions) => DynamicModule]> = [
  ['forRoot', (options) => BymaxNotificationModule.forRoot(options)],
  ['forRootAsync', (options) => BymaxNotificationModule.forRootAsync({ useFactory: () => options })]
]

/** Every metadata entry a class carries, by key. */
function metadataOf(target: object): Map<unknown, unknown> {
  return new Map(
    Reflect.getMetadataKeys(target).map((key) => [key, Reflect.getMetadata(key, target)])
  )
}

/** The contribution the module's own contributor makes for these options. */
async function contributionOf(
  register: (options: BymaxNotificationModuleOptions) => DynamicModule,
  options: BymaxNotificationModuleOptions
): Promise<NotificationCapabilityContribution> {
  const moduleRef = await Test.createTestingModule({ imports: [register(options)] }).compile()
  return moduleRef.get(NotificationCapabilitiesContributor).contributeCapabilities()
}

/** The enabled flag of each name of a contribution. */
function flagsOf(contribution: NotificationCapabilityContribution): Record<string, boolean> {
  return Object.fromEntries(
    contribution.capabilities.map(({ name, isEnabled }) => [name, isEnabled])
  )
}

describe('the capability contract', () => {
  it('marks the contributor with the metadata the real decorator writes', () => {
    class Twin {}
    Injectable()(Twin)
    BymaxCapabilityContributor(BYMAX_NOTIFICATION_CAPABILITIES)(Twin)

    const own = metadataOf(NotificationCapabilitiesContributor)
    const real = metadataOf(Twin)
    // The constructor parameter metadata exists only on the contributor, which injects its inputs.
    own.delete('design:paramtypes')
    own.delete('self:paramtypes')
    real.delete('design:paramtypes')

    expect(own).toEqual(real)
  })

  it('is written against the contract version of the real package', async () => {
    const { contractVersion } = await contributionOf(FORMS[0]![1], PUSH_ONLY)

    expect(contractVersion).toBe(BYMAX_CAPABILITY_CONTRACT_VERSION)
  })

  it('has the types of the real package', () => {
    expect(SAME_SHAPES).toEqual([true, true, true])
  })
})

describe.each(FORMS)('the contribution through %s', (_label, register) => {
  it('lists exactly the closed list of names, with the package and its version', async () => {
    const contribution = await contributionOf(register, PUSH_ONLY)

    expect(BYMAX_NOTIFICATION_CAPABILITIES).toEqual([
      'notification.email',
      'notification.otp',
      'notification.push',
      'notification.push.devices',
      'notification.deliveryLog',
      'notification.inbox',
      'notification.preferences'
    ])
    expect(contribution).toMatchObject({
      contractVersion: 1,
      package: '@bymax-one/nest-notification',
      version
    })
    expect(contribution.capabilities.map(({ name }) => name)).toEqual([
      ...BYMAX_NOTIFICATION_CAPABILITIES
    ])
  })

  it('reports only a push channel as on when that is all that is configured', async () => {
    expect(flagsOf(await contributionOf(register, PUSH_ONLY))).toEqual({
      'notification.email': false,
      'notification.otp': false,
      'notification.push': true,
      'notification.push.devices': false,
      'notification.deliveryLog': false,
      'notification.inbox': false,
      'notification.preferences': false
    })
  })

  it('reports the push names as off when only the email channel is configured', async () => {
    expect(flagsOf(await contributionOf(register, EMAIL_ONLY))).toEqual({
      'notification.email': true,
      'notification.otp': false,
      'notification.push': false,
      'notification.push.devices': false,
      'notification.deliveryLog': false,
      'notification.inbox': false,
      'notification.preferences': false
    })
  })

  it('reports every name as on when everything is configured', async () => {
    expect(Object.values(flagsOf(await contributionOf(register, EVERYTHING)))).toEqual(
      BYMAX_NOTIFICATION_CAPABILITIES.map(() => true)
    )
  })

  it.each([
    ['email', 'notification.email', { email: EVERYTHING.email }],
    ['otp', 'notification.otp', { otp: EVERYTHING.otp }],
    ['inbox', 'notification.inbox', { inbox: EVERYTHING.inbox }],
    ['preferences', 'notification.preferences', { preferences: EVERYTHING.preferences }],
    ['push devices', 'notification.push.devices', { push: EVERYTHING.push }]
  ] as Array<[string, string, BymaxNotificationModuleOptions]>)(
    'switches %s on by its own option alone',
    async (_name, flag, own) => {
      const flags = flagsOf(await contributionOf(register, { ...PUSH_ONLY, ...own }))

      expect(
        Object.entries(flags)
          .filter(([, on]) => on)
          .map(([name]) => name)
          .sort()
      ).toEqual([flag, 'notification.push'].sort())
    }
  )

  it('reads the delivery log as off for the no-op default and on for a host repository', async () => {
    const withoutRepository = await contributionOf(register, PUSH_ONLY)
    const withRepository = await contributionOf(register, {
      ...PUSH_ONLY,
      audit: { repository: new InMemoryNotificationLogRepository() }
    })

    expect(flagsOf(withoutRepository)['notification.deliveryLog']).toBe(false)
    expect(flagsOf(withRepository)['notification.deliveryLog']).toBe(true)
  })

  describe('the delivery log is on exactly when create is not the no-op create', () => {
    class EmptySubclass extends NoOpNotificationLogRepository {}
    class OverridingSubclass extends NoOpNotificationLogRepository {
      override async create(): Promise<void> {}
    }
    const shapes: ReadonlyArray<readonly [string, () => INotificationLogRepository, boolean]> = [
      ['the stock no-op repository', () => new NoOpNotificationLogRepository(), false],
      ['an empty subclass of it, which still discards', () => new EmptySubclass(), false],
      ['a subclass that overrides create', () => new OverridingSubclass(), true],
      [
        'an object that implements the interface on its own',
        () => ({
          name: 'own',
          create: async () => {},
          query: async () => ({ items: [], total: 0 })
        }),
        true
      ],
      ['the in-memory repository', () => new InMemoryNotificationLogRepository(), true],
      [
        'a no-op instance given its own create',
        () => Object.assign(new NoOpNotificationLogRepository(), { create: async () => {} }),
        true
      ]
    ]

    it.each(shapes)('reads %s', async (_label, build, expected) => {
      const contribution = await contributionOf(register, {
        ...PUSH_ONLY,
        audit: { repository: build() }
      })

      expect(flagsOf(contribution)['notification.deliveryLog']).toBe(expected)
    })
  })

  it('makes public only the inbox, the preferences and the device registry', async () => {
    const contribution = await contributionOf(register, EVERYTHING)

    expect(
      contribution.capabilities.filter(({ isPublic }) => isPublic === true).map(({ name }) => name)
    ).toEqual(['notification.push.devices', 'notification.inbox', 'notification.preferences'])
    expect(contribution.capabilities.every(({ isPublic }) => typeof isPublic === 'boolean')).toBe(
      true
    )
  })

  it('is frozen at every level, as the tuple is', async () => {
    const contribution = await contributionOf(register, EVERYTHING)

    expect(
      [
        BYMAX_NOTIFICATION_CAPABILITIES,
        contribution,
        contribution.capabilities,
        ...contribution.capabilities
      ].every((part) => Object.isFrozen(part))
    ).toBe(true)
  })

  it('carries no secret, address or key of the options', async () => {
    const text = JSON.stringify(
      await contributionOf(register, {
        ...EVERYTHING,
        email: { provider: makeProvider(), defaultFrom: 'sentinel-from-7f3a@example.test' },
        push: {
          provider: PUSH,
          devices: {
            store: new InMemoryPushDeviceStore(),
            idSecret: 'sentinel-secret-7f3a'.padEnd(32, 'x')
          }
        },
        global: { redisNamespace: 'sentinel-ns-7f3a' }
      })
    )

    expect(text).toContain('"notification.push.devices"')
    expect(text).not.toMatch(/sentinel-/)
  })

  it('builds and answers without reading a file', async () => {
    const reads = [
      jest.spyOn(fs, 'readFileSync'),
      jest.spyOn(fs, 'readFile'),
      jest.spyOn(fs.promises, 'readFile')
    ]

    const moduleRef = await Test.createTestingModule({ imports: [register(EVERYTHING)] }).compile()
    moduleRef.get(NotificationCapabilitiesContributor).contributeCapabilities()

    expect(reads.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0])
  })

  it('answers the same frozen contribution on every call', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [register(EVERYTHING)] }).compile()
    const contributor = moduleRef.get(NotificationCapabilitiesContributor)

    expect(contributor.contributeCapabilities()).toBe(contributor.contributeCapabilities())
  })
})

describe('the registration', () => {
  /** The names of this package among those the real core publishes, which adds its own. */
  function ownNames(published: Readonly<Record<string, boolean>>): Record<string, boolean> {
    return Object.fromEntries(
      Object.entries(published).filter(([name]) => name.startsWith('notification.'))
    )
  }

  it.each(FORMS)('is a provider of the module, through %s', (_label, register) => {
    expect(register(PUSH_ONLY).providers).toContain(NotificationCapabilitiesContributor)
  })

  /** Boot an application from the given imports, run the check, and close it. */
  async function withApp<T>(
    imports: (DynamicModule | Type)[],
    check: (app: INestApplicationContext) => T
  ): Promise<T> {
    const root: Type = class Root {}
    const app = await NestFactory.createApplicationContext(
      { module: root, imports },
      { logger: false, abortOnError: false }
    )
    try {
      await app.init()
      return check(app)
    } finally {
      await app.close()
    }
  }

  const core = (): DynamicModule => BymaxCoreModule.forRoot({ capabilities: { enabled: true } })

  it.each(FORMS)(
    'is collected by the real core, which accepts every name and publishes the three: %s',
    async (_label, register) => {
      const document = await withApp([register(EVERYTHING), core()], (app) =>
        app.get(CapabilitiesService, { strict: false }).getPublicDocument()
      )

      expect(ownNames(document.capabilities)).toEqual({
        'notification.push.devices': true,
        'notification.inbox': true,
        'notification.preferences': true
      })
    }
  )

  it.each(FORMS)(
    'publishes the three names as off when nothing of them is set: %s',
    async (_label, register) => {
      const document = await withApp([register(PUSH_ONLY), core()], (app) =>
        app.get(CapabilitiesService, { strict: false }).getPublicDocument()
      )

      expect(ownNames(document.capabilities)).toEqual({
        'notification.push.devices': false,
        'notification.inbox': false,
        'notification.preferences': false
      })
    }
  )

  it('is refused by the real core when another contributor claims a name of this package', async () => {
    @BymaxCapabilityContributor(['notification.inbox'])
    @Injectable()
    class Rival implements ICapabilityContributor {
      public contributeCapabilities(): CapabilityContribution {
        return {
          contractVersion: BYMAX_CAPABILITY_CONTRACT_VERSION,
          package: 'rival',
          version: '1.0.0',
          capabilities: [{ name: 'notification.inbox', isEnabled: true }]
        }
      }
    }
    @Module({ providers: [Rival] })
    class RivalModule {}

    const providers = await withApp([BymaxNotificationModule.forRoot(PUSH_ONLY), core()], (app) =>
      [...app.get(ModulesContainer).values()].flatMap((module) => [...module.providers.values()])
    )
    expect(
      providers.some(({ instance }) => instance instanceof NotificationCapabilitiesContributor)
    ).toBe(true)
    await expect(
      withApp([BymaxNotificationModule.forRoot(PUSH_ONLY), RivalModule, core()], () => undefined)
    ).rejects.toThrow('two capability contributors claim')
  })
})
