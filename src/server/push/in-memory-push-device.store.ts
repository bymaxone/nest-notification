/**
 * @fileoverview Process-local device store for development and tests.
 * @layer infrastructure
 */

import { Injectable } from '@nestjs/common'

import type {
  IPushDeviceStore,
  PushDevice,
  PushDeviceUpsert
} from '../interfaces/push-device-store.interface'
import { assertIdentifies } from '../utils/tenant-scope'
import { assertDeviceWrite, assertRemoveBatch } from './push-device-write'

const OWNER = 'InMemoryPushDeviceStore'

/**
 * Device store held in this process. Devices are lost on restart and not shared between instances:
 * use {@link RedisPushDeviceStore} or a database store in production. Every method changes the maps
 * with no await inside, which is what makes `upsert` atomic.
 */
@Injectable()
export class InMemoryPushDeviceStore implements IPushDeviceStore {
  readonly name = 'memory'
  /** By tenant, then by token. */
  private readonly tenants = new Map<string, Map<string, PushDevice>>()

  /**
   * @param device - The device to store.
   * @param maxDevices - How many devices the user is left with at most.
   * @returns Whether the user did not hold the token before.
   * @throws NotificationException (`INVALID_SCOPE_IDENTIFIER`) When the tenant, user or token
   *   identifies nothing.
   */
  async upsert(device: PushDevice, maxDevices: number): Promise<PushDeviceUpsert> {
    const { tenantId, userId, token } = device
    assertDeviceWrite(OWNER, device, maxDevices)
    const others = this.held(tenantId, userId)
      .filter((held) => held.token !== token)
      .sort((left, right) => left.lastSeenAt - right.lastSeenAt)
    const devices = this.tenants.get(tenantId) ?? new Map<string, PushDevice>()
    this.tenants.set(tenantId, devices)
    const previous = devices.get(token)
    const registeredAt = previous?.userId === userId ? previous.registeredAt : undefined
    for (const oldest of others.slice(0, Math.max(0, others.length - maxDevices + 1))) {
      devices.delete(oldest.token)
    }
    devices.set(token, {
      ...structuredClone(device),
      registeredAt: registeredAt ?? device.registeredAt
    })
    return { isNew: registeredAt === undefined }
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user who must hold the token.
   * @param token - The token to remove.
   * @returns Whether it was removed.
   */
  async remove(tenantId: string, userId: string, token: string): Promise<boolean> {
    if (!this.held(tenantId, userId).some((device) => device.token === token)) {
      return false
    }
    return this.tenants.get(tenantId)?.delete(token) === true
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param tokens - The tokens to remove, whoever holds them.
   * @returns How many there were.
   */
  async removeMany(tenantId: string, tokens: readonly string[]): Promise<number> {
    assertIdentifies(OWNER, 'tenantId', tenantId)
    assertRemoveBatch(OWNER, tokens)
    const devices = this.tenants.get(tenantId)
    return tokens.filter((token) => devices?.delete(token) === true).length
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the devices belong to.
   * @returns Copies of the devices.
   */
  async listByUser(tenantId: string, userId: string): Promise<PushDevice[]> {
    return structuredClone(this.held(tenantId, userId))
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the devices belong to.
   * @returns How many devices the user holds.
   */
  async countByUser(tenantId: string, userId: string): Promise<number> {
    return this.held(tenantId, userId).length
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @returns How many devices the tenant holds.
   */
  async countByTenant(tenantId: string): Promise<number> {
    assertIdentifies(OWNER, 'tenantId', tenantId)
    return this.tenants.get(tenantId)?.size ?? 0
  }

  /**
   * @returns How many devices the store holds.
   */
  async countAll(): Promise<number> {
    return [...this.tenants.values()].reduce((total, devices) => total + devices.size, 0)
  }

  private held(tenantId: string, userId: string): PushDevice[] {
    assertIdentifies(OWNER, 'tenantId', tenantId)
    assertIdentifies(OWNER, 'userId', userId)
    const devices = [...(this.tenants.get(tenantId)?.values() ?? [])]
    return devices.filter((device) => device.userId === userId)
  }
}
