/**
 * @fileoverview Writes the one warning of a push send that failed, from closed values only.
 * @layer utils
 *
 * What reaches the line: the provider's name (as the host supplied it, bounded and with invisible
 * characters written out), a reason from the closed `PushFailureReason` set, whether a retry can be
 * expected to succeed, and two counts. A device token, the title, the body, the data payload, a
 * credential and the provider's own error text never do: the reason is looked up in the closed set,
 * and anything outside it is `unknown`.
 */

import type { Logger } from '@nestjs/common'

import type { PushFailureReason } from '../../shared/types/push.types'
import { NOTIFICATION_LOG_EVENTS } from '../constants/log-events.constants'
import { logEvent } from './log-event'

const REASONS: ReadonlySet<string> = new Set<PushFailureReason>([
  'token_unregistered',
  'token_invalid',
  'message_too_big',
  'rate_limited',
  'provider_unavailable',
  'credentials',
  'unknown'
])

/** The reasons that are about one device token (a payload that is too big is about the message, not the token): a send that fails only for these says nothing about the provider. */
const TOKEN_LEVEL: ReadonlySet<PushFailureReason> = new Set<PushFailureReason>([
  'token_unregistered',
  'token_invalid'
])

/** What a failed send tells the operator. */
export interface PushFailureNotice {
  /** The provider's name, already bounded for a log line. */
  provider: string
  /** The reasons of the failed tokens, as the provider gave them; any value outside the closed set is `unknown`. */
  reasons: readonly unknown[]
  /** Whether a retry can be expected to succeed. */
  retryable: boolean
  /** How many tokens the provider was asked to serve. */
  tokens: number
  /** How many of them failed. */
  failed: number
  /** `true` when the provider answered per token; `false` when it threw, or answered in a shape that cannot be matched to the tokens. */
  answered: boolean
}

/** A reason from the closed set; `unknown` for anything else, which keeps the provider's own words out. */
export function closedReason(value: unknown): PushFailureReason {
  return typeof value === 'string' && REASONS.has(value) ? (value as PushFailureReason) : 'unknown'
}

/** The reason a thrown error names, `unknown` when it names none or cannot be read: the error comes from code that is not ours. */
export function reasonOfError(error: unknown): PushFailureReason {
  try {
    return closedReason(Reflect.get(Object(error), 'reason'))
  } catch {
    return 'unknown'
  }
}

/**
 * Whether a send the provider answered per token is worth a warning: every token failed, and not
 * only for reasons that belong to a token. A batch of unregistered devices is the host's to prune.
 *
 * @param reasons - The reason of each failed token.
 * @param tokens - How many tokens the provider was asked to serve.
 * @returns `true` when the answer says the provider could not serve the send.
 */
export function failsTheSend(reasons: readonly unknown[], tokens: number): boolean {
  return (
    tokens > 0 &&
    reasons.length === tokens &&
    reasons.some((reason) => !TOKEN_LEVEL.has(closedReason(reason)))
  )
}

/**
 * Writes the warning, once per send.
 *
 * @param logger - The service's logger.
 * @param notice - What failed.
 */
export function logPushFailure(logger: Logger, notice: PushFailureNotice): void {
  const distinct = [...new Set(notice.reasons.map(closedReason))].sort()
  const reason = distinct.length === 1 ? (distinct[0] as PushFailureReason) : 'mixed'
  logEvent(
    logger,
    'warn',
    NOTIFICATION_LOG_EVENTS.PUSH_SEND_FAILED,
    '[PUSH_SEND_FAILED] The push provider failed the send; see the fields for the reason.',
    undefined,
    {
      provider: notice.provider,
      reason,
      retryable: notice.retryable,
      tokens: notice.tokens,
      failed: notice.failed,
      answered: notice.answered
    }
  )
}
