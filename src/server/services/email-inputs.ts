/**
 * @fileoverview What a caller gives the email service: the input of a send and of a template send.
 * @layer application
 */

import type { EmailSendOptions } from '../interfaces/email-provider.interface'
import type { NotificationPreferenceRef } from '../interfaces/notification-preferences.interface'

/** An email tag pair. */
export type EmailTag = { name: string; value: string }

/**
 * The only mark an audit entry may carry from a send: the message was a test the host sent on an
 * administrator's behalf. Any other key or value is refused at runtime, so a JavaScript caller
 * cannot use it to put data into the delivery log.
 */
export type EmailAuditMark = { readonly isTest: true }

/** Input for `EmailService.send` — the caller supplies the rendered body. */
export interface EmailSendInput {
  tenantId: string
  to: string | string[]
  subject: string
  html: string
  text?: string
  from?: string
  fromName?: string
  replyTo?: string
  cc?: string | string[]
  bcc?: string | string[]
  tags?: ReadonlyArray<EmailTag>
  attachments?: EmailSendOptions['attachments']
  /** Associated user id, recorded in the audit entry. */
  userId?: string
  /**
   * Recorded as the `purpose` of the audit entry. A template send sets it to the template key, so a
   * caller of `sendTemplate` has no way to name another; a send whose body the caller rendered
   * records none unless it names one here.
   */
  auditPurpose?: string
  /**
   * Secret values (e.g. an OTP code the body carries) redacted from the audit
   * entry's `errorMessage` when a provider failure echoes them back.
   *
   * Precision where text is published on purpose — NOT a barrier. Matching is
   * literal, so the same bytes in another transfer encoding are missed; set
   * {@link EmailSendInput.publishProviderText} to `false` when the body must
   * not surface at all.
   */
  auditRedactValues?: readonly string[]
  /**
   * Whether a delivery failure may surface the text the PROVIDER authored —
   * its message, its stack, and the `cause` chain built from them. Defaults to
   * `true`, which keeps full diagnosability for ordinary mail.
   *
   * Set it to `false` for a message whose body carries a credential. A relay
   * that quotes the rejected content puts the body into its error, and a
   * declared value cannot be relied on to remove it: redaction predicts shapes,
   * and a body quoted in base64 matches nothing. With this `false` the failure
   * carries no provider-authored byte — no `cause`, and no message in the audit
   * entry — only the SMTP reply codes a fixed grammar can express, which are
   * the same whatever the body held.
   */
  publishProviderText?: boolean
  /** Send only if this user's preferences allow this event. Never on OTP or security mail. */
  preference?: NotificationPreferenceRef
  /**
   * Marks the audit entry of this send, the sent one and the failed one alike, with `metadata:
   * { isTest: true }`. Only that value is accepted; anything else is refused before the send.
   */
  auditMetadata?: EmailAuditMark
}

/** Input for `EmailService.sendTemplate` — the renderer produces the body. */
export interface EmailSendTemplateInput {
  tenantId: string
  to: string | string[]
  template: string
  data: Record<string, unknown>
  locale?: string
  from?: string
  fromName?: string
  replyTo?: string
  tags?: ReadonlyArray<EmailTag>
  userId?: string
  /**
   * Secret values (e.g. an OTP code inside `data`) redacted from the audit
   * entry's `errorMessage` when a provider failure echoes them back.
   */
  auditRedactValues?: readonly string[]
  /**
   * Whether a delivery failure may surface provider-authored text. Forwarded
   * verbatim to `EmailService.send` — see
   * {@link EmailSendInput.publishProviderText}, which documents why a declared
   * value cannot substitute for it.
   */
  publishProviderText?: boolean
  /** Send only if this user's preferences allow this event. Never on OTP or security mail. */
  preference?: NotificationPreferenceRef
  /**
   * Marks the audit entry of this send, the sent one and the failed one alike, with `metadata:
   * { isTest: true }`. Only that value is accepted; anything else is refused before the send.
   */
  auditMetadata?: EmailAuditMark
  /**
   * Text put before the rendered subject, once, after the render: at most 32 characters, no
   * control character. The subject is otherwise passed whole, with no length bound added.
   */
  subjectPrefix?: string
  /**
   * Called once, after the render and immediately before the provider is handed the message. A
   * hook that throws stops the send: nothing reaches the provider and no entry is written.
   */
  beforeDispatch?: () => void
}

/**
 * Input for `EmailService.sendPlatformTemplate`: a template send of the platform itself. It has no
 * `tenantId` and no `preference`, since a preference belongs to a user of a tenant; the entry it
 * writes carries `tenantId: null`.
 */
export type EmailSendPlatformTemplateInput = Omit<EmailSendTemplateInput, 'tenantId' | 'preference'>

/**
 * A send as the service goes on with it: one of a tenant, or one of the platform, which has no
 * tenant and no `preference`. The second kind is built by `sendPlatformTemplate` only.
 */
export type Scoped<T extends { tenantId: string; preference?: unknown }> =
  T | (Omit<T, 'tenantId' | 'preference'> & { tenantId: null; preference?: undefined })

/** What a send resolves with: a refused one has an empty `messageId` and `isSkipped`. */
export interface EmailDeliveryResult {
  messageId: string
  isSkipped?: true
}
