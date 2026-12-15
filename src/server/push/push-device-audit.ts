/**
 * @fileoverview The audit trail of a device action: `requested` before it, its outcome after.
 * @layer application
 */

import type { Logger } from '@nestjs/common'

import { NOTIFICATION_ERROR_CODES } from '../../shared/constants/error-codes'
import { NotificationException } from '../errors/notification-exception'
import type {
  INotificationLogRepository,
  NotificationLogEntry,
  NotificationLogOutcome,
  NotificationLogVerb
} from '../interfaces/notification-log-repository.interface'
import { auditAfterAcceptance } from '../utils/accepted-answer'
import { writeAudit } from '../utils/audit-write'
import { AuditWriteWarning } from '../utils/audit-write-warning'
import { isLibraryError } from '../utils/is-library-error'
import { checkedAwait, own } from '../utils/realm-root'

const { AUDIT_LOG_FAILED } = NOTIFICATION_ERROR_CODES

/** The audited actions of the device registry. */
export type DeviceAction = 'registered' | 'unregistered'

/** What an entry says about the action. The token and the label are never among it. */
export interface DeviceAuditFacts {
  readonly action: DeviceAction
  readonly tenantId: string
  readonly userId: string
  /** The device's id. */
  readonly target: string
  readonly details: Readonly<Record<string, unknown>>
}

const VERBS: Record<DeviceAction, NotificationLogVerb> = {
  registered: 'push_device_registered',
  unregistered: 'push_device_unregistered'
}

/**
 * Writes the entries of a device action. Before the action the entry is `requested` and its
 * failure refuses the action: nothing has been applied. After it the outcome is recorded on a
 * best effort: a failure is logged, without a token, and never undoes the change.
 */
export class PushDeviceAudit {
  private readonly warning: AuditWriteWarning

  /**
   * @param sink - The audit repository (a no-op when none is configured).
   * @param logger - Where a lost outcome is warned.
   * @param maskRecipient - Masks the user id into the entry's recipient.
   * @param storeName - The device store's name.
   * @param owner - The boundary named in a realm refusal.
   */
  constructor(
    private readonly sink: INotificationLogRepository,
    logger: Logger,
    private readonly maskRecipient: (userId: string) => string,
    private readonly storeName: () => string,
    private readonly owner: string
  ) {
    this.warning = new AuditWriteWarning(logger, 'push')
  }

  private readonly warn = (error: unknown): void => {
    this.warning.warn(error)
  }

  /**
   * Records that the action is about to be applied.
   *
   * @throws NotificationException `NOTIFICATION_AUDIT_FAILED` when the entry is not written.
   */
  async requested(facts: DeviceAuditFacts): Promise<void> {
    try {
      await checkedAwait(
        writeAudit(
          () => this.sink.create(this.entry(facts, 'requested')),
          false,
          this.warn,
          this.owner
        ),
        this.owner
      )
    } catch (error) {
      if (!isLibraryError(error) || error.code !== AUDIT_LOG_FAILED) {
        throw error
      }
      // The sink's error rides on `cause` only: its text can quote the entry.
      throw new NotificationException('NOTIFICATION_AUDIT_FAILED', undefined, {
        cause: error.cause
      })
    }
  }

  /** Records how the action ended. Never refuses it. */
  async settled(
    facts: DeviceAuditFacts,
    outcome: Exclude<NotificationLogOutcome, 'requested'>
  ): Promise<void> {
    await checkedAwait(
      writeAudit(() => this.sink.create(this.entry(facts, outcome)), true, this.warn, this.owner),
      this.owner
    )
  }

  /**
   * Records an action a send applied after the provider had the messages. A sink that changes the
   * realm is warned about and goes no further: refusing now would have the caller send again.
   */
  async afterAcceptance(facts: DeviceAuditFacts): Promise<void> {
    const write = writeAudit(
      () => this.sink.create(this.entry(facts, 'succeeded')),
      true,
      this.warn,
      this.owner
    )
    await own(auditAfterAcceptance(write, this.warn, this.owner), this.owner)
  }

  private entry(facts: DeviceAuditFacts, outcome: NotificationLogOutcome): NotificationLogEntry {
    return {
      timestamp: Date.now(),
      tenantId: facts.tenantId,
      channel: 'push',
      verb: VERBS[facts.action],
      recipient: this.maskRecipient(facts.userId),
      userId: facts.userId,
      providerName: this.storeName(),
      action: `notification.push_device.${facts.action}`,
      outcome,
      actor: { id: facts.userId, tenantId: facts.tenantId },
      target: facts.target,
      details: { ...facts.details }
    }
  }
}
