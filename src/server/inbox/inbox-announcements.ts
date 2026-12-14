/**
 * @fileoverview Calls the host's announcer without letting it fail or hold back a write.
 * @layer application
 */

import type { Logger } from '@nestjs/common'

import { NOTIFICATION_LOG_EVENTS } from '../constants/log-events.constants'
import type { IInboxAnnouncer, InboxAnnouncement } from '../interfaces/inbox-announcer.interface'
import { logEvent } from '../utils/log-event'
import { settledWithin } from '../utils/observe'
import { assertStandardRealmRoot, checkedAwait, own } from '../utils/realm-root'

/** The longest a write waits for the announcer. */
export const ANNOUNCE_TIMEOUT_MS = 2000

/** The shortest time between two warnings. */
export const ANNOUNCE_WARNING_INTERVAL_MS = 60_000

const OWNER = 'InboxService'

const CODE = '[BYMAX_NOTIFICATION_INBOX_ANNOUNCE_FAILED]'

/** The announcements of one inbox. The warning is rate limited: an outage touches every write. */
export class InboxAnnouncements {
  private lastLoggedAt: number | undefined

  /**
   * @param announcer - The host's live seam.
   * @param logger - Where the warning goes.
   */
  constructor(
    private readonly announcer: IInboxAnnouncer,
    private readonly logger: Logger
  ) {}

  /**
   * @param event - What changed.
   * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` on a changed realm; never for the
   * announcer's failure.
   */
  async send(event: InboxAnnouncement): Promise<void> {
    let delivered = false
    const call = (async (): Promise<void> => {
      await checkedAwait(this.announcer.announce(event) as Promise<void>, OWNER)
      delivered = true
    })()
    await checkedAwait(settledWithin(own(call, OWNER), ANNOUNCE_TIMEOUT_MS), OWNER)
    // The announcer is host code: the realm is judged once it has run.
    assertStandardRealmRoot(OWNER)
    if (!delivered) {
      this.warn(`failed or did not settle in ${String(ANNOUNCE_TIMEOUT_MS)} ms`)
    }
  }

  /**
   * Records that an announcement was not made, at most once per interval.
   *
   * @param reason - Why, in a fixed vocabulary: it is logged.
   */
  warn(reason: string): void {
    const now = Date.now()
    const elapsed = now - (this.lastLoggedAt ?? Number.NEGATIVE_INFINITY)
    // A wall clock that stepped backward counts as the interval having passed.
    if (elapsed >= 0 && elapsed < ANNOUNCE_WARNING_INTERVAL_MS) {
      return
    }
    this.lastLoggedAt = now
    logEvent(
      this.logger,
      'warn',
      NOTIFICATION_LOG_EVENTS.INBOX_ANNOUNCE_FAILED,
      `${CODE} An inbox announcement ${reason}; the write is unaffected.`
    )
  }
}
