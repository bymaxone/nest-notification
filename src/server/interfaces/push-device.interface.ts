/**
 * @fileoverview Inputs and answers of the push device registry.
 * @layer domain
 */

import type { PushFailureReason, PushPlatform } from '../../shared/types/push.types'
import type { IPushDeviceStore } from './push-device-store.interface'
import type { PushSendOptions } from './push-provider.interface'

/** The device registry of the push channel. */
export interface PushDevicesOptions {
  /** Where the devices are kept. A ready instance, or a class with no constructor parameters. */
  store: IPushDeviceStore | (new () => IPushDeviceStore)
  /** The cap on the devices of one user: 1 to 100. Default: 10. */
  maxDevicesPerUser?: number
  /**
   * Keys the `deviceId` of a tenant's token, at least 32 bytes. Keep it with the application's secrets;
   * changing it changes every `deviceId`.
   */
  idSecret: string
}

/** Whose devices. */
export interface PushDeviceScope {
  tenantId: string
  userId: string
}

/** Whose tenant. */
export interface PushDeviceTenantScope {
  tenantId: string
}

/** A device to register. The token is a credential: it is never echoed, logged or audited. */
export interface PushDeviceRegisterInput extends PushDeviceScope {
  /** The provider's device token, 16 to 256 characters with no whitespace or control character. */
  token: string
  platform: PushPlatform
  /** A name the user sees, trimmed, at most 64 characters. */
  label?: string
}

/** What registering a device answers. */
export interface PushDeviceRegisterResult {
  /** The device's id: the only handle a read, an audit entry or an unregister by id carries. */
  deviceId: string
  /** `false` when this user already held the token. */
  isNew: boolean
}

/** A device to unregister: exactly one of `token` or `deviceId`, among the caller's own devices. */
export type PushDeviceUnregisterInput = PushDeviceScope &
  ({ token: string; deviceId?: never } | { deviceId: string; token?: never })

/** What unregistering answers. It is the same whether the device never existed or is another user's. */
export interface PushDeviceUnregisterResult {
  isRemoved: boolean
}

/** A number of devices. */
export interface PushDeviceCount {
  devices: number
}

/** How the registry is configured. Every value is `null` or `false` when it is not. */
export interface PushDeviceConfig {
  isConfigured: boolean
  store: string | null
  maxDevicesPerUser: number | null
  /** Whether `idSecret` is set. The secret itself is never answered. */
  idSecretConfigured: boolean
}

/** A push for every device a user has registered. The message fields are those of `PushSendOptions`. */
export interface PushSendToUserInput extends Omit<PushSendOptions, 'tokens'> {
  tenantId: string
  /** Whose devices receive it; also the user the entries of the send are recorded for. */
  userId: string
  /** What the push is about: 1 to 64 characters of `a-z`, `0-9`, `_`, `.` and `-`, recorded as the entry's `purpose`. */
  category?: string
  /** Send only if the user's preferences allow this event on `push`. */
  preference?: { event: string }
}

/** What a send to a user answers. No device token and no `deviceId` is among it. */
export interface PushSendToUserResult {
  /** How many devices the user had. */
  devices: number
  /** How many of them the provider accepted. */
  accepted: number
  /** How many tokens the send removed because the provider reported them unregistered. */
  removed: number
  /** How many devices failed, by the provider's reason. */
  failures: Partial<Record<PushFailureReason, number>>
  /** `true` when the user's preferences refused the push: nothing was read or sent. */
  isSkipped?: true
}
