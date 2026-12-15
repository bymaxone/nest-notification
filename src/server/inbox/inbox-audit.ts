/**
 * @fileoverview The audit trail of an inbox write: `requested` before it, its outcome after.
 * @layer application
 */

import type { Logger } from '@nestjs/common'

import { NOTIFICATION_ERROR_CODES } from '../../shared/constants/error-codes'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationException } from '../errors/notification-exception'
import type {
  INotificationLogRepository,
  NotificationLogEntry,
  NotificationLogOutcome
} from '../interfaces/notification-log-repository.interface'
import { writeAudit } from '../utils/audit-write'
import { AuditWriteWarning } from '../utils/audit-write-warning'
import { isLibraryError } from '../utils/is-library-error'
import { checkedAwait } from '../utils/realm-root'

const { AUDIT_LOG_FAILED } = NOTIFICATION_ERROR_CODES

/** Whose inbox an entry is about. */
export interface InboxAuditScope {
  readonly tenantId: string
  readonly userId: string
}

/** What an entry says beyond who and when. The title, the body and the target are never among it. */
export type InboxAuditFacts = Pick<NotificationLogEntry, 'verb' | 'purpose' | 'metadata'>

/**
 * Writes the entries of an inbox write. Before the write the entry is `requested` and its failure
 * refuses the write: nothing has been applied. After it the outcome is recorded on a best effort:
 * a failure is logged and never undoes the change.
 */
export class InboxAudit {
  private readonly warning: AuditWriteWarning

  /**
   * @param sink - The audit repository (a no-op when none is configured).
   * @param logger - Where a lost entry is warned.
   * @param audit - The resolved `audit` option, read at each write.
   * @param storeName - The inbox store's name.
   * @param owner - The boundary named in a realm refusal.
   */
  constructor(
    private readonly sink: INotificationLogRepository,
    logger: Logger,
    private readonly audit: ResolvedNotificationOptions['audit'],
    private readonly storeName: () => string,
    private readonly owner: string
  ) {
    this.warning = new AuditWriteWarning(logger, 'inbox')
  }

  private readonly warn = (error: unknown): void => {
    this.warning.warn(error)
  }

  /**
   * Records that the write is about to be applied, whatever `audit.swallowErrors` says.
   *
   * @throws NotificationException `NOTIFICATION_AUDIT_FAILED` when the entry is not written.
   */
  requested(scope: InboxAuditScope, facts: InboxAuditFacts): Promise<void> {
    return this.write(scope, facts, 'requested', false)
  }

  /**
   * Records a decision that no write follows, such as a publish the preferences refused. The entry
   * is the whole record, so `audit.swallowErrors` decides whether its loss is told.
   *
   * @throws NotificationException `NOTIFICATION_AUDIT_FAILED` when the entry is not written and
   * `audit.swallowErrors` is `false`.
   */
  alone(scope: InboxAuditScope, facts: InboxAuditFacts): Promise<void> {
    return this.write(scope, facts, undefined, this.audit.swallowErrors)
  }

  /** Records how the write ended. Never refuses it. */
  settled(
    scope: InboxAuditScope,
    facts: InboxAuditFacts,
    outcome: Exclude<NotificationLogOutcome, 'requested'>
  ): Promise<void> {
    return this.write(scope, facts, outcome, true)
  }

  private async write(
    scope: InboxAuditScope,
    facts: InboxAuditFacts,
    outcome: NotificationLogOutcome | undefined,
    isSwallowed: boolean
  ): Promise<void> {
    try {
      await checkedAwait(
        writeAudit(
          () => this.sink.create(this.entry(scope, facts, outcome)),
          isSwallowed,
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

  private entry(
    scope: InboxAuditScope,
    facts: InboxAuditFacts,
    outcome: NotificationLogOutcome | undefined
  ): NotificationLogEntry {
    return {
      timestamp: Date.now(),
      tenantId: scope.tenantId,
      channel: 'in_app',
      recipient: this.audit.maskRecipient(scope.userId),
      userId: scope.userId,
      providerName: this.storeName(),
      ...facts,
      ...(outcome === undefined ? {} : { outcome })
    }
  }
}
