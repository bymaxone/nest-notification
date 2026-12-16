/**
 * @fileoverview Audit sink that escapes every entry before the host's repository stores it.
 * @layer infrastructure
 */

import type {
  INotificationLogRepository,
  NotificationLogEntry
} from '../interfaces/notification-log-repository.interface'
import { escapeAuditEntry } from '../utils/audit-escape'
import { readHostName } from '../utils/host-name'
import { isRecordablePurpose } from '../utils/tenant-scope'

/**
 * Wraps the host's {@link INotificationLogRepository} so that every entry written through it is
 * passed through `escapeAuditEntry` first. The host's own instance is left untouched.
 */
export class EscapingLogRepository implements INotificationLogRepository {
  /** The wrapped repository's name. */
  readonly name: string

  /** @param inner - The host's repository that receives the escaped entries. */
  constructor(private readonly inner: INotificationLogRepository) {
    this.name = readHostName(() => inner.name)
  }

  /**
   * Writes `entry` to the wrapped repository with its strings escaped. A `purpose` that
   * {@link isRecordablePurpose} refuses is left out, never refused, truncated or escaped: a send
   * does not fail on its audit, and a stored purpose is then always the text a filter can name.
   */
  async create(entry: NotificationLogEntry): Promise<void> {
    const { purpose, ...rest } = entry
    const kept = isRecordablePurpose(purpose) ? entry : rest
    await this.inner.create(escapeAuditEntry(kept))
  }
}
