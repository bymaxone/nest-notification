/**
 * @fileoverview What the email service takes from a failed provider call: the reply codes, the
 * status of the failure and the values to scrub from the provider's text.
 * @layer application
 */

import { HttpStatus } from '@nestjs/common'

import type { EmailSendOptions } from '../interfaces/email-provider.interface'
import { isUnavailableProviderError } from '../utils/availability'
import type { DeliveryStatus } from '../utils/delivery-status'
import { isBasicStatus, isEnhancedStatus } from '../utils/delivery-status'
import { collectEchoedExcerpts } from '../utils/redact'

/**
 * Stands in for the provider's own message when the caller set
 * `publishProviderText: false`. A fixed label, so the audit entry records THAT
 * delivery failed without recording anything the provider wrote.
 */
export const WITHHELD_PROVIDER_TEXT = '[provider text withheld]'

/**
 * Reads reply codes a provider attached to the error it threw, when it has
 * already applied the grammar itself.
 *
 * A provider that withholds its own text cannot leave the codes in the message
 * for this service to parse back out — the message is a fixed label by then —
 * so it attaches them instead. Reading is guarded: the value is consumer code.
 *
 * @param error - The failure the provider threw.
 * @returns The attached codes, or `undefined` when the provider attached none.
 */
export function readAttachedStatus(error: unknown): DeliveryStatus | undefined {
  // No `instanceof` guard: reading a property off a primitive yields undefined
  // rather than throwing, and the only failure mode left — a hostile getter or
  // proxy trap — is what the catch is for. A guard here would be a branch no
  // input can distinguish.
  try {
    const carrier = error as { deliveryStatus?: unknown; deliveryEnhancedStatus?: unknown }
    // Each property is read EXACTLY ONCE and then validated from the snapshot.
    // A stateful getter would otherwise return a well-formed code to the checks
    // and arbitrary provider text to the assignment — validating a value that
    // never reaches the audit entry.
    const rawStatus: unknown = carrier.deliveryStatus
    const rawEnhanced: unknown = carrier.deliveryEnhancedStatus
    // Validated against the SAME grammar the extractor applies, not merely
    // type-checked: these values come from provider code, and a provider that
    // attached the quoted body as a "status" would otherwise have it published
    // by the one path whose promise is that only the grammar gets out.
    const status = typeof rawStatus === 'number' && isBasicStatus(rawStatus) ? rawStatus : undefined
    const enhanced =
      typeof rawEnhanced === 'string' && isEnhancedStatus(rawEnhanced) ? rawEnhanced : undefined
    if (status === undefined && enhanced === undefined) {
      return undefined
    }
    return {
      ...(status !== undefined ? { status } : {}),
      ...(enhanced !== undefined ? { enhanced } : {})
    }
  } catch {
    // A hostile getter contributes nothing; the message grammar still applies.
    return undefined
  }
}

/**
 * The status override of a failed send: 503 when the provider could not be reached, timed out or
 * answered with a transient reply, nothing (the catalog's 502) when it answered and refused. A
 * caller told 503 may try again later. The rule is the service's, so a provider of the host's own
 * that throws the error its client gave it, a reply number and nothing else, is classified too.
 */
export function unavailableStatus(error: unknown): { status?: HttpStatus } {
  return isUnavailableProviderError(error) ? { status: HttpStatus.SERVICE_UNAVAILABLE } : {}
}

/**
 * Assembles every value to scrub from a provider failure: the caller's
 * declared secrets plus any excerpt of the rendered body the error is
 * ECHOING — a policy/DLP relay that quotes the rejected content puts the
 * body (and any secret inside it) into the error without the caller having
 * declared anything. Echo detection starts from the collected excerpts so
 * that with nothing declared and nothing echoed the list is verifiably
 * empty and the text is only masked.
 */
export function gatherRedactionValues(
  parts: readonly string[],
  declared: readonly string[] | undefined,
  sendOptions: EmailSendOptions
): readonly string[] {
  // The WHOLE bounded window of the chain is inspected — message and stack at every `cause` link —
  // because a wrapper with a generic outer message can carry the echo only in a nested cause, and
  // discovery reading the top level alone would choose the raw-cause path with that plaintext
  // aboard. Each field on its own: what is found is removed from each field separately, so a piece
  // that spans two fields must be a substring of the field it came from.
  // Array literals, not `push(...list)`: spreading a list into a call overflows the stack.
  return [
    ...collectEchoedExcerpts(parts, sendOptions.html),
    ...collectEchoedExcerpts(parts, sendOptions.text),
    ...(declared ?? [])
  ]
}
