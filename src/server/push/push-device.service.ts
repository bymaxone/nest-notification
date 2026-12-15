/**
 * @fileoverview `PushDeviceService`: reads of the push device registry.
 * @layer application
 */

import { Inject, Injectable, Optional } from '@nestjs/common'

import type { PushDeviceView } from '../../shared/types/push.types'
import {
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_PUSH_DEVICE_STORE
} from '../bymax-notification.constants'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationException } from '../errors/notification-exception'
import type { IPushDeviceStore } from '../interfaces/push-device-store.interface'
import type {
  PushDeviceConfig,
  PushDeviceCount,
  PushDeviceScope,
  PushDeviceTenantScope
} from '../interfaces/push-device.interface'
import { refuseInput } from '../utils/bounded-list'
import { readHostName } from '../utils/host-name'
import { assertStandardRealmRoot, checkedAwait, ownChecked } from '../utils/realm-root'
import { scopeIdentifier } from '../utils/scope-identifier'
import { deviceCountOf, deviceViewsOf, PushDeviceAnswerError } from './push-device-answer'
import type { ResolvedPushDevices } from './push-device-options'

const OWNER = 'PushDeviceService'

/** What one configured registry is made of. */
interface Configured {
  devices: ResolvedPushDevices
  store: IPushDeviceStore
}

function nameOf(store: IPushDeviceStore): string {
  return readHostName(() => store.name)
}

/** The fields of an input, each read once. */
function fieldsOf<T extends object>(input: T): Partial<Record<keyof T, unknown>> {
  if (typeof input !== 'object' || input === null) {
    throw refuseInput(OWNER, 'input', 'expected an object')
  }
  return input as Partial<Record<keyof T, unknown>>
}

/**
 * The devices registered for push, per tenant and user. No method answers a token. Without
 * `push.devices` every method but `describeConfig` throws `PUSH_DEVICES_NOT_CONFIGURED`.
 */
@Injectable()
export class PushDeviceService {
  /**
   * @param options - The resolved, frozen module options.
   * @param store - The configured device store; absent without `push.devices`.
   */
  constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly options: ResolvedNotificationOptions,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_PUSH_DEVICE_STORE)
    private readonly store: IPushDeviceStore | null | undefined
  ) {}

  /**
   * How the registry is configured. Never throws for a missing option. The platform total that
   * `countPlatform` answers may be approximate, depending on the store.
   *
   * @returns The bound and the store's name, or `isConfigured: false`.
   */
  describeConfig(): PushDeviceConfig {
    const devices = this.options.push?.devices
    const store = devices ? this.store : null
    return {
      isConfigured: Boolean(store),
      store: store ? nameOf(store) : null,
      maxDevicesPerUser: devices?.maxDevicesPerUser ?? null,
      idSecretConfigured: Boolean(devices)
    }
  }

  /**
   * A user's devices, the most recently seen first.
   *
   * @param input - Whose devices.
   * @returns The devices, each named by its `deviceId`.
   * @throws NotificationException `PUSH_DEVICES_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER` or
   * `PUSH_DEVICE_STORE_UNAVAILABLE`.
   */
  listForUser(input: PushDeviceScope): Promise<PushDeviceView[]> {
    return ownChecked(this.listed(input), OWNER)
  }

  /**
   * How many devices a tenant holds.
   *
   * @param input - Whose tenant.
   * @returns The count.
   * @throws NotificationException As {@link listForUser}.
   */
  count(input: PushDeviceTenantScope): Promise<PushDeviceCount> {
    return ownChecked(this.counted(input), OWNER)
  }

  /**
   * How many devices the store holds across tenants, for a platform operator. `RedisPushDeviceStore`
   * answers an approximate total: it is updated after each write, not atomically with it.
   *
   * @returns The count.
   * @throws NotificationException `PUSH_DEVICES_NOT_CONFIGURED` or `PUSH_DEVICE_STORE_UNAVAILABLE`.
   */
  countPlatform(): Promise<PushDeviceCount> {
    return ownChecked(this.platformCounted(), OWNER)
  }

  private async listed(input: PushDeviceScope): Promise<PushDeviceView[]> {
    const { devices } = this.require()
    const fields = fieldsOf(input)
    const scope = {
      tenantId: scopeIdentifier(OWNER, 'tenantId', fields.tenantId),
      userId: scopeIdentifier(OWNER, 'userId', fields.userId)
    }
    return checkedAwait(
      this.ask(
        (store) => store.listByUser(scope.tenantId, scope.userId),
        (answer) => deviceViewsOf(answer, scope, devices.deviceIdOf)
      ),
      OWNER
    )
  }

  private async counted(input: PushDeviceTenantScope): Promise<PushDeviceCount> {
    this.require()
    const tenantId = scopeIdentifier(OWNER, 'tenantId', fieldsOf(input).tenantId)
    const devices = await checkedAwait(
      this.ask((store) => store.countByTenant(tenantId), deviceCountOf),
      OWNER
    )
    return { devices }
  }

  private async platformCounted(): Promise<PushDeviceCount> {
    const devices = await checkedAwait(
      this.ask((store) => store.countAll(), deviceCountOf),
      OWNER
    )
    return { devices }
  }

  private require(): Configured {
    const devices = this.options.push?.devices
    if (!devices || !this.store) {
      throw new NotificationException('PUSH_DEVICES_NOT_CONFIGURED')
    }
    return { devices, store: this.store }
  }

  /**
   * Calls the store and reads its answer; any failure of either is the store's. A store's error is
   * not attached: its message or stack can quote a token, and a logger that walks causes prints it.
   */
  private async ask<T>(
    call: (store: IPushDeviceStore) => Promise<unknown>,
    read: (answer: unknown) => T
  ): Promise<T> {
    const { store } = this.require()
    let result: T | undefined
    let failure: { cause?: PushDeviceAnswerError } | undefined
    try {
      result = read(await checkedAwait(call(store), OWNER))
    } catch (error) {
      failure = error instanceof PushDeviceAnswerError ? { cause: error } : {}
    }
    assertStandardRealmRoot(OWNER)
    if (failure) {
      throw new NotificationException(
        'PUSH_DEVICE_STORE_UNAVAILABLE',
        { providerName: nameOf(store) },
        failure
      )
    }
    return result as T
  }
}
