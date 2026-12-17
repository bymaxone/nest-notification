/**
 * @fileoverview Holds the admin module to its registration forms: `forRoot` and `forRootAsync`
 * both resolve the service, neither is global unless asked, a bad option fails at registration
 * naming the option and never its value, and no controller or guard is registered.
 * @layer admin
 */

import { Inject, Injectable, Module } from '@nestjs/common'
import type { DynamicModule } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { BymaxNotificationModule, InMemoryOtpStorage } from '@bymax-one/nest-notification'

import { BymaxNotificationAdminModule } from './bymax-notification-admin.module'
import { NotificationAdminService } from './notification-admin.service'

/** The notification module every row registers; built per row so a bad option fails a row. */
function notification(): DynamicModule {
  return BymaxNotificationModule.forRoot({
    otp: { storage: new InMemoryOtpStorage(), resendCooldownSeconds: 0 }
  })
}

@Injectable()
class Limits {
  readonly maxLimit = 25
}

@Module({ providers: [Limits], exports: [Limits] })
class LimitsModule {}

describe('BymaxNotificationAdminModule', () => {
  it('should resolve the service with every channel absent', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxNotificationAdminModule.forRoot()]
    })
      .useMocker(() => ({}))
      .compile()

    expect(moduleRef.get(NotificationAdminService)).toBeInstanceOf(NotificationAdminService)
  })

  it('should resolve the service from forRoot next to the notification module', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        notification(),
        BymaxNotificationAdminModule.forRoot({ maxLimit: 20, defaultLimit: 20 })
      ]
    }).compile()

    expect(moduleRef.get(NotificationAdminService)).toBeInstanceOf(NotificationAdminService)
  })

  it('should resolve the service from forRootAsync with an injected factory', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        notification(),
        BymaxNotificationAdminModule.forRootAsync({
          imports: [LimitsModule],
          inject: [Limits],
          useFactory: (limits: Limits) => ({ maxLimit: limits.maxLimit, defaultLimit: 10 })
        })
      ]
    }).compile()

    expect((await moduleRef.get(NotificationAdminService).describeConfig()).bounds.maxLimit).toBe(
      25
    )
  })

  it('should resolve forRootAsync without imports or inject', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        notification(),
        BymaxNotificationAdminModule.forRootAsync({ useFactory: () => ({}) })
      ]
    }).compile()

    expect(moduleRef.get(NotificationAdminService)).toBeDefined()
  })

  it('should be global only when asked', () => {
    expect(BymaxNotificationAdminModule.forRoot().global).toBe(false)
    expect(BymaxNotificationAdminModule.forRoot({ isGlobal: false }).global).toBe(false)
    expect(BymaxNotificationAdminModule.forRoot({ isGlobal: true }).global).toBe(true)
    expect(BymaxNotificationAdminModule.forRootAsync({ useFactory: () => ({}) }).global).toBe(false)
    expect(
      BymaxNotificationAdminModule.forRootAsync({ isGlobal: true, useFactory: () => ({}) }).global
    ).toBe(true)
  })

  it('should register the service and no controller', () => {
    const module = BymaxNotificationAdminModule.forRoot()

    expect(module.controllers).toBeUndefined()
    expect(module.exports).toEqual([NotificationAdminService])
  })

  it('should export the service from forRootAsync and register no controller', () => {
    const module = BymaxNotificationAdminModule.forRootAsync({ useFactory: () => ({}) })

    expect(module.controllers).toBeUndefined()
    expect(module.exports).toEqual([NotificationAdminService])
  })

  it('should let a consumer module resolve the service forRootAsync registered', async () => {
    @Injectable()
    class Consumer {
      constructor(@Inject(NotificationAdminService) readonly admin: NotificationAdminService) {}
    }
    @Module({
      imports: [BymaxNotificationAdminModule.forRootAsync({ useFactory: () => ({}) })],
      providers: [Consumer]
    })
    class ConsumerModule {}

    const moduleRef = await Test.createTestingModule({ imports: [notification(), ConsumerModule] })
      .useMocker(() => ({}))
      .compile()

    expect(moduleRef.get(Consumer).admin).toBeInstanceOf(NotificationAdminService)
  })

  it('should fail registration naming the option, never its value', () => {
    expect(() => BymaxNotificationAdminModule.forRoot({ maxLimit: 101 })).toThrow(/maxLimit/)
  })

  it('should fail a forRootAsync factory result the same way', async () => {
    const build = Test.createTestingModule({
      imports: [
        notification(),
        BymaxNotificationAdminModule.forRootAsync({ useFactory: () => ({ timeoutMs: -5 }) })
      ]
    }).compile()

    await expect(build).rejects.toThrow('timeoutMs must be a positive integer')
    await expect(build).rejects.not.toThrow('-5')
  })
})
