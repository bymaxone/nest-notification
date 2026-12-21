/**
 * @fileoverview The names and the closed value sets of everything the observability subpath
 * publishes: four metrics, two spans, one readiness check. Every label value comes from one of the
 * sets below, so nothing a caller supplies can become a label and the series cannot grow.
 * @layer observability
 */

import type { PushFailureReason } from '@bymax-one/nest-notification/shared'

/** The metrics, by what they count. Names follow `bymax_<library>_<thing>_<unit>`. */
export const NOTIFICATION_METRIC_NAMES = {
  messages: 'bymax_notification_messages_total',
  sendDuration: 'bymax_notification_send_duration_seconds',
  otp: 'bymax_notification_otp_total',
  pushFailures: 'bymax_notification_push_failures_total'
} as const

/** The channels a send is counted on. */
export const NOTIFICATION_SEND_CHANNELS = ['email', 'push'] as const

/** How a send ends. */
export const NOTIFICATION_SEND_OUTCOMES = ['sent', 'failed', 'rejected', 'skipped'] as const

/** What happens to a code. */
export const NOTIFICATION_OTP_EVENTS = ['issued', 'verified', 'failed', 'locked'] as const

/** Why a push token failed: the closed `PushFailureReason` set, as the `reason` label's values. */
export const NOTIFICATION_PUSH_FAILURE_REASONS = [
  'token_unregistered',
  'token_invalid',
  'message_too_big',
  'rate_limited',
  'provider_unavailable',
  'credentials',
  'unknown'
] as const satisfies readonly PushFailureReason[]

/** The `template` label of a send that names no template. */
export const NOTIFICATION_NO_TEMPLATE = 'none'

/** The `template` and `purpose` label of a value outside the registered set. */
export const NOTIFICATION_OTHER_LABEL = 'other'

/** The most values the `template` label, or the `purpose` label, can take besides its fallbacks. */
export const NOTIFICATION_MAX_LABEL_VALUES = 100

/** What a template key must look like to be a `template` label value. */
export const NOTIFICATION_TEMPLATE_LABEL_PATTERN = /^[a-z0-9_.-]{1,64}$/

/** The attribute a span carries, in the `bymax.<library>.<attribute>` form. */
export const NOTIFICATION_SPAN_CHANNEL_ATTRIBUTE = 'bymax.notification.channel'

/** The name the tracer is asked for. */
export const NOTIFICATION_TRACER_NAME = '@bymax-one/nest-notification'

/** The name the readiness check reports under. */
export const NOTIFICATION_HEALTH_NAME = 'notification'
