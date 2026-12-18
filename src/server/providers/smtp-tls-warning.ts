/**
 * @fileoverview The warning a provider gives, once at construction, when the certificate of the
 * relay will not be verified. It states the condition and nothing else, and it never refuses: a
 * development relay with a self-signed certificate is a legitimate setup.
 * @layer infrastructure
 */

import type { Logger } from '@nestjs/common'

import { NOTIFICATION_LOG_EVENTS } from '../constants/log-events.constants'
import { logEvent } from '../utils/log-event'

/** The text of the warning. */
export const TLS_OFF_WARNING = '[SMTP_TLS_OFF] TLS verification is off'

/**
 * Warns when the effective TLS verification is off: `tls.rejectUnauthorized` is `false`, or it is
 * unset and the process environment sets `NODE_TLS_REJECT_UNAUTHORIZED` to `0`, which Node then
 * applies. A set option wins over the environment, so `true` is silent whatever the environment says.
 *
 * @param logger - Where the warning goes.
 * @param tls - The validated `tls` option of the provider.
 * @param env - The process environment.
 */
export function warnTlsVerificationOff(
  logger: Logger,
  tls: { readonly rejectUnauthorized?: boolean } | undefined,
  env: NodeJS.ProcessEnv = process.env
): void {
  const set = tls?.rejectUnauthorized
  if (set === false || (set === undefined && env['NODE_TLS_REJECT_UNAUTHORIZED'] === '0')) {
    logEvent(logger, 'warn', NOTIFICATION_LOG_EVENTS.SMTP_TLS_OFF, TLS_OFF_WARNING)
  }
}
