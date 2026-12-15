/**
 * @fileoverview `PushDeviceService`: reads and writes of the push device registry.
 * @layer application
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common'

import type { PushDeviceView } from '../../shared/types/push.types'
import {
  BYMAX_NOTIFICATION_AUDIT_SINK,
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_PUSH_DEVICE_STORE
} from '../bymax-notification.constants'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationException } from '../errors/notification-exception'
import type { INotificationLogRepository } from '../interfaces/notification-log-repository.interface'
import type { IPushDeviceStore } from '../interfaces/push-device-store.interface'
import type {
  PushDeviceConfig,
  PushDeviceCount,
  PushDeviceRegisterInput,
  PushDeviceRegisterResult,
  PushDeviceScope,
  PushDeviceTenantScope,
  PushDeviceUnregisterInput,
  PushDeviceUnregisterResult
} from '../interfaces/push-device.interface'
import { refuseInput } from '../utils/bounded-list'
import { readHostName } from '../utils/host-name'
import { assertStandardRealmRoot, checkedAwait, ownChecked } from '../utils/realm-root'
import { scopeIdentifier } from '../utils/scope-identifier'
import {
  deviceCountOf,
  deviceViewsOf,
  isAnswerRefusal,
  removedOf,
  tokenOfDevice,
  upsertedOf
} from './push-device-answer'
import { PushDeviceAudit, type DeviceAuditFacts } from './push-device-audit'
import { registrationOf, unregistrationOf } from './push-device-input'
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
  private readonly logger = new Logger(PushDeviceService.name)
  private readonly auditTrail: PushDeviceAudit

  /**
   * @param options - The resolved, frozen module options.
   * @param store - The configured device store; absent without `push.devices`.
   * @param auditLog - The audit-log repository (no-op when none configured).
   */
  constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly options: ResolvedNotificationOptions,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_PUSH_DEVICE_STORE)
    private readonly store: IPushDeviceStore | null | undefined,
    @Inject(BYMAX_NOTIFICATION_AUDIT_SINK)
    auditLog: INotificationLogRepository
  ) {
    this.auditTrail = new PushDeviceAudit(
      auditLog,
      this.logger,
      (userId) => this.options.audit.maskRecipient(userId),
      () => nameOf(this.require().store),
      OWNER
    )
  }

  /**
   * Registers a device for a user, or refreshes it. The `requested` audit entry is written before
   * the store is written and its failure refuses the call; the outcome entry is best effort.
   *
   * @param input - The device and whose it is. The token is never answered, logged or audited.
   * @returns The device's id and whether the user held the token already.
   * @throws NotificationException `PUSH_DEVICES_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER`,
   * `PUSH_INVALID_DEVICE`, `NOTIFICATION_AUDIT_FAILED` (nothing was applied) or
   * `PUSH_DEVICE_STORE_UNAVAILABLE`.
   */
  register(input: PushDeviceRegisterInput): Promise<PushDeviceRegisterResult> {
    return ownChecked(this.registered(input), OWNER)
  }

  /**
   * Removes one of a user's devices, by its token or by its `deviceId`. A device that is not the
   * user's, or does not exist, answers `isRemoved: false`: the answer tells nothing of another user.
   *
   * @param input - Whose device, and exactly one of `token` or `deviceId`.
   * @returns Whether a device was removed.
   * @throws NotificationException As {@link register}.
   */
  unregister(input: PushDeviceUnregisterInput): Promise<PushDeviceUnregisterResult> {
    return ownChecked(this.unregistered(input), OWNER)
  }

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

  private async registered(input: PushDeviceRegisterInput): Promise<PushDeviceRegisterResult> {
    const { devices } = this.require()
    const registration = registrationOf(input)
    const { tenantId, userId, token, platform, label } = registration
    const deviceId = devices.deviceIdOf(tenantId, token)
    const facts: DeviceAuditFacts = {
      action: 'registered',
      tenantId,
      userId,
      target: deviceId,
      details: { platform }
    }
    await this.auditTrail.requested(facts)
    const now = Date.now()
    const device = {
      tenantId,
      userId,
      token,
      platform,
      ...(label === undefined ? {} : { label }),
      registeredAt: now,
      lastSeenAt: now
    }
    const isNew = await this.applied(
      facts,
      () => this.ask((store) => store.upsert(device, devices.maxDevicesPerUser), upsertedOf),
      (changed) => ({ platform, isNew: changed })
    )
    return { deviceId, isNew }
  }

  private async unregistered(
    input: PushDeviceUnregisterInput
  ): Promise<PushDeviceUnregisterResult> {
    const { devices } = this.require()
    const request = unregistrationOf(input)
    const { tenantId, userId } = request
    const held =
      'token' in request
        ? request.token
        : await checkedAwait(
            this.ask(
              (store) => store.listByUser(tenantId, userId),
              (answer) =>
                tokenOfDevice(answer, { tenantId, userId }, request.deviceId, devices.deviceIdOf)
            ),
            OWNER
          )
    if (held === undefined) {
      // Nothing of the user's has that id: there is no device to name, remove or audit.
      return { isRemoved: false }
    }
    const facts: DeviceAuditFacts = {
      action: 'unregistered',
      tenantId,
      userId,
      target: devices.deviceIdOf(tenantId, held),
      details: {}
    }
    await this.auditTrail.requested(facts)
    const isRemoved = await this.applied(
      facts,
      () => this.ask((store) => store.remove(tenantId, userId, held), removedOf),
      (changed) => ({ isRemoved: changed })
    )
    return { isRemoved }
  }

  /**
   * Applies a change after its `requested` entry, then records how it ended. An outcome that
   * cannot be written is logged and never changes what the caller is told.
   */
  private async applied(
    facts: DeviceAuditFacts,
    change: () => Promise<boolean>,
    detailsOf: (changed: boolean) => Record<string, unknown>
  ): Promise<boolean> {
    let changed: boolean
    try {
      changed = await checkedAwait(change(), OWNER)
    } catch (error) {
      await this.auditTrail.settled(facts, 'failed')
      throw error
    }
    await this.auditTrail.settled({ ...facts, details: detailsOf(changed) }, 'succeeded')
    return changed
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
    let failure: { cause?: TypeError } | undefined
    try {
      result = read(await checkedAwait(call(store), OWNER))
    } catch (error) {
      failure = isAnswerRefusal(error) ? { cause: error } : {}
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
