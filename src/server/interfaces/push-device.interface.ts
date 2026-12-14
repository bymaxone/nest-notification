/**
 * @fileoverview Inputs and answers of the push device registry.
 * @layer domain
 */

import type { IPushDeviceStore } from './push-device-store.interface'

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
