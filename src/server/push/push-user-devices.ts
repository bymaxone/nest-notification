/**
 * @fileoverview The devices a send to a user reads and prunes.
 * @layer application
 *
 * A token goes no further than the call that sends to it or removes it: what this answers and
 * audits is a count or a `deviceId`, and a failure of the store carries none.
 */

import type { Logger } from '@nestjs/common'

import { NOTIFICATION_LOG_EVENTS } from '../constants/log-events.constants'
import type { IPushDeviceStore } from '../interfaces/push-device-store.interface'
import type { PushDeviceScope } from '../interfaces/push-device.interface'
import { logEvent } from '../utils/log-event'
import { checkedAwait } from '../utils/realm-root'
import { deviceCountOf, deviceTokensOf } from './push-device-answer'
import type { PushDeviceAudit } from './push-device-audit'
import type { ResolvedPushDevices } from './push-device-options'
import { askDeviceStore } from './push-store-ask'

/** What the registry is asked on behalf of a send to a user. */
export class PushUserDevices {
  /**
   * @param devices - The resolved registry options.
   * @param store - The configured device store.
   * @param logger - Where a prune that failed is warned.
   * @param trail - Writes the entry of each device a send removed.
   * @param owner - The component that asks, for a realm refusal.
   */
  constructor(
    private readonly devices: ResolvedPushDevices,
    private readonly store: IPushDeviceStore,
    private readonly logger: Logger,
    private readonly trail: PushDeviceAudit,
    private readonly owner: string
  ) {}

  /**
   * @param scope - Whose devices.
   * @returns The tokens of the user's devices.
   * @throws NotificationException `PUSH_DEVICE_STORE_UNAVAILABLE`.
   */
  tokensOf(scope: PushDeviceScope): Promise<string[]> {
    return askDeviceStore(
      this.store,
      this.owner,
      (store) => store.listByUser(scope.tenantId, scope.userId),
      (answer) => deviceTokensOf(answer, scope, this.devices.deviceIdOf)
    )
  }

  /**
   * Removes the devices a provider reported unregistered, and records each as removed. A store that
   * fails is warned and counted as having removed none: the send they follow already happened. The
   * store answers a count, which names no device: each is recorded only when the count covers all.
   *
   * @param scope - Whose devices.
   * @param tokens - The tokens to remove.
   * @returns How many devices the store removed.
   */
  async prune(scope: PushDeviceScope, tokens: readonly string[]): Promise<number> {
    let removed: number
    try {
      removed = await checkedAwait(
        askDeviceStore(
          this.store,
          this.owner,
          (store) => store.removeMany(scope.tenantId, tokens),
          (answer) => deviceCountOf(answer, tokens.length)
        ),
        this.owner
      )
    } catch {
      // Only the count reaches the line: the store's error can quote a token.
      logEvent(
        this.logger,
        'warn',
        NOTIFICATION_LOG_EVENTS.PUSH_PRUNE_FAILED,
        '[PUSH_PRUNE_FAILED] Devices the provider reported unregistered could not be removed; the send is not affected.',
        undefined,
        { tokens: tokens.length }
      )
      return 0
    }
    if (removed === tokens.length) {
      for (const token of tokens) {
        await checkedAwait(
          this.trail.settled(
            {
              action: 'unregistered',
              tenantId: scope.tenantId,
              userId: scope.userId,
              target: this.devices.deviceIdOf(scope.tenantId, token),
              details: { reason: 'token_unregistered', source: 'send' }
            },
            'succeeded'
          ),
          this.owner
        )
      }
    }
    return removed
  }
}
