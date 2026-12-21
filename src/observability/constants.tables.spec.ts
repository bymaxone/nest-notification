/**
 * @fileoverview Pins every `as const` table in the observability constants by exact value. A
 * mutation run does not change a member of such a table, so only an assertion on the whole
 * value keeps each entry in place.
 * @layer observability
 */

import {
  NOTIFICATION_METRIC_NAMES,
  NOTIFICATION_OTP_EVENTS,
  NOTIFICATION_SEND_CHANNELS,
  NOTIFICATION_SEND_OUTCOMES
} from './constants'

describe('observability constants tables', () => {
  // The metric names are the names a dashboard queries; a renamed or dropped one breaks it
  // silently.
  it('should name exactly the four published metrics', () => {
    expect(NOTIFICATION_METRIC_NAMES).toStrictEqual({
      messages: 'bymax_notification_messages_total',
      sendDuration: 'bymax_notification_send_duration_seconds',
      otp: 'bymax_notification_otp_total',
      pushFailures: 'bymax_notification_push_failures_total'
    })
  })

  // Each list is a label-value set; a missing or extra member changes a metric's cardinality.
  it('should list exactly the send channels, send outcomes and OTP events', () => {
    expect(NOTIFICATION_SEND_CHANNELS).toStrictEqual(['email', 'push'])
    expect(NOTIFICATION_SEND_OUTCOMES).toStrictEqual(['sent', 'failed', 'rejected', 'skipped'])
    expect(NOTIFICATION_OTP_EVENTS).toStrictEqual(['issued', 'verified', 'failed', 'locked'])
  })
})
