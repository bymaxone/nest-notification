/**
 * @fileoverview The admin module: registers {@link NotificationAdminService}. It ships no
 * controller and no guard; the host mounts its own behind its own authorization.
 * @layer admin
 */

import { Module } from '@nestjs/common'
import type { DynamicModule, FactoryProvider } from '@nestjs/common'

import { resolveAdminOptions } from './admin-options'
import { BYMAX_NOTIFICATION_ADMIN_OPTIONS } from './admin.constants'
import type { NotificationAdminAsyncOptions, NotificationAdminOptions } from './admin.types'
import { NotificationAdminService } from './notification-admin.service'

/** Registers the admin reads next to a registered `BymaxNotificationModule`. */
@Module({})
export class BymaxNotificationAdminModule {
  /**
   * Registers the admin service.
   * @param options - Every one optional; see {@link NotificationAdminOptions}.
   * @throws Error naming an option that is not a positive integer, never its value.
   */
  static forRoot(options: NotificationAdminOptions = {}): DynamicModule {
    return {
      module: BymaxNotificationAdminModule,
      global: options.isGlobal === true,
      providers: [
        { provide: BYMAX_NOTIFICATION_ADMIN_OPTIONS, useValue: resolveAdminOptions(options) },
        NotificationAdminService
      ],
      exports: [NotificationAdminService]
    }
  }

  /** Registers the admin service with options a factory builds. */
  static forRootAsync(options: NotificationAdminAsyncOptions): DynamicModule {
    const provider: FactoryProvider = {
      provide: BYMAX_NOTIFICATION_ADMIN_OPTIONS,
      useFactory: async (...args: never[]) =>
        resolveAdminOptions(await options.useFactory(...args)),
      inject: [...(options.inject ?? [])]
    }
    return {
      module: BymaxNotificationAdminModule,
      global: options.isGlobal === true,
      imports: [...(options.imports ?? [])],
      providers: [provider, NotificationAdminService],
      exports: [NotificationAdminService]
    }
  }
}
