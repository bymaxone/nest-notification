/**
 * @fileoverview Channel-agnostic notification façade.
 * @layer application
 *
 * A uniform `dispatch({ channel, tenantId, payload })` API over the per-channel
 * services, plus throwing accessors (`getEmail` / `getOtp`) and channel discovery
 * (`getEnabledChannels`). Channel services are `@Optional()`: a channel that was
 * not configured is simply absent, and dispatching to it throws `CHANNEL_DISABLED`.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { OnModuleInit } from '@nestjs/common'

import type { NotificationChannel } from '../../shared/types/notification-channel.types'
import { NOTIFICATION_LOG_EVENTS } from '../constants/log-events.constants'
import { NotificationException } from '../errors/notification-exception'
import type { NotificationPreferenceRef } from '../interfaces/notification-preferences.interface'
import type { OtpVerifyResult } from '../interfaces/otp-storage.interface'
import type { PushSendResult } from '../interfaces/push-provider.interface'
import { accepted, isAccepted } from '../utils/accepted-answer'
import { copyFields, refuseInput } from '../utils/bounded-list'
import { logEvent } from '../utils/log-event'
import { readOtpAction } from '../utils/otp-input'
import { PUSH_KEYS } from '../utils/push-send-input'
import { assertStandardRealmRoot, own, ownChecked, pinOnce } from '../utils/realm-root'
import { DISPATCH_EMAIL_KEYS } from './dispatch-email-keys'
import { EmailService } from './email.service'
import type { EmailSendInput, EmailDeliveryResult, EmailSendTemplateInput } from './email.service'
import { OtpService } from './otp.service'
import type { OtpGenerateResult } from './otp.service'
import { PushService } from './push.service'
import type { PushSendInput } from './push.service'

/** An email tag pair. */
type EmailTag = { name: string; value: string }

/** Email dispatch payload — either a `template` (+ `data`) or a raw `subject` + `html`. */
export interface EmailDispatchPayload {
  to: string | string[]
  template?: string
  data?: Record<string, unknown>
  locale?: string
  subject?: string
  html?: string
  text?: string
  from?: string
  fromName?: string
  replyTo?: string
  tags?: ReadonlyArray<EmailTag>
  userId?: string
  /** Send only if this user's preferences allow this event. */
  preference?: NotificationPreferenceRef
}

/** OTP dispatch payload — `action` selects generate (default) / verify / consume. */
export interface OtpDispatchPayload {
  recipient: string
  purpose: string
  action?: 'generate' | 'verify' | 'consume'
  /** Required when `action === 'verify'`. */
  code?: string
  deliverVia?: 'email' | 'manual'
  emailTemplate?: string
  emailData?: Record<string, unknown>
  locale?: string
  userId?: string
}

/** Push dispatch payload — the tokens and the message; the tenant is the request's. */
export type PushDispatchPayload = Omit<PushSendInput, 'tenantId'>

/** The fields of a dispatch request, read by name so the root prototype is never asked. */
export const DISPATCH_KEYS = ['channel', 'tenantId', 'payload'] as const
/** The fields of an OTP payload, read by name so the root prototype is never asked. */
export const OTP_PAYLOAD_KEYS = [
  'action',
  'recipient',
  'purpose',
  'userId',
  'code',
  'deliverVia',
  'emailTemplate',
  'emailData',
  'locale'
] as const satisfies readonly (keyof OtpDispatchPayload)[]

/** Discriminated dispatch input, one variant per channel. */
export type DispatchInput =
  | { channel: 'email'; tenantId: string; payload: EmailDispatchPayload }
  | { channel: 'otp'; tenantId: string; payload: OtpDispatchPayload }
  | { channel: 'push'; tenantId: string; payload: PushDispatchPayload }

/** Discriminated dispatch result, one variant per channel. */
export type DispatchResult =
  | { channel: 'email'; messageId: string; isSkipped?: true }
  | { channel: 'otp'; result: OtpGenerateResult | OtpVerifyResult | void }
  | { channel: 'push'; result: PushSendResult }

/** Uniform façade over the configured channel services. */
@Injectable()
export class NotificationService implements OnModuleInit {
  private readonly logger = new Logger(NotificationService.name)

  /**
   * @param emailService - The email service, present only when the email channel is configured.
   * @param otpService - The OTP service, present only when the OTP channel is configured.
   */
  constructor(
    @Optional() @Inject(EmailService) private readonly emailService?: EmailService,
    @Optional() @Inject(OtpService) private readonly otpService?: OtpService,
    @Optional() @Inject(PushService) private readonly pushService?: PushService
  ) {}

  /**
   * Dispatches a notification to the channel named in `input`.
   *
   * @param input - The channel-discriminated dispatch request.
   * @returns The channel-discriminated result.
   * @throws NotificationException `CHANNEL_DISABLED` (channel not configured),
   * `EMAIL_MISSING_BODY` (email payload has neither a template nor subject+html) or
   * `INVALID_SCOPE_IDENTIFIER` (the request is not an object, its channel is not email, otp or
   * push, an email payload is null or undefined, or an otp or push payload is not an object). A
   * push payload that is a list is refused by `PushService`, as `tokens` expecting a list, because
   * it carries none. A channel that is not configured answers `CHANNEL_DISABLED` first.
   */
  dispatch(input: DispatchInput): Promise<DispatchResult> {
    // Pinned and checked as it is handed over: the caller's own `await` reads nothing off the realm.
    return ownChecked(this.route(input), 'NotificationService')
  }

  /** Reads the request once and routes it to its channel. */
  private async route(input: DispatchInput): Promise<DispatchResult> {
    if (typeof input !== 'object' || input === null) {
      throw refuseInput('NotificationService', 'input', 'must be an object')
    }
    // The request is read once: the channel that routes is the channel whose payload is used.
    const { channel, tenantId, payload } = copyFields(input, DISPATCH_KEYS)
    if (channel !== 'email' && channel !== 'push' && channel !== 'otp') {
      throw refuseInput('NotificationService', 'channel', 'expected email, otp or push')
    }
    if (channel === 'email') {
      const sent = await own(this.dispatchEmail(tenantId, payload), 'NotificationService')
      const { messageId } = sent
      // Asked as its own field: a key planted on the realm root is not an answer.
      const skipped = Object.hasOwn(sent, 'isSkipped') ? { isSkipped: true as const } : {}
      return accepted({ channel: 'email', messageId, ...skipped })
    }
    if (channel === 'push') {
      const result = await own(this.dispatchPush(tenantId, payload), 'NotificationService')
      const answer: DispatchResult = { channel: 'push', result }
      return isAccepted(result) ? accepted(answer) : answer
    }
    const result = await own(this.dispatchOtp(tenantId, payload), 'NotificationService')
    const answer: DispatchResult = { channel: 'otp', result }
    return isAccepted(result) ? accepted(answer) : answer
  }

  /**
   * Lists the channels whose service is present and reports itself configured.
   *
   * @returns The enabled channels.
   */
  getEnabledChannels(): NotificationChannel[] {
    const channels: NotificationChannel[] = []
    if (this.emailService?.isConfigured()) {
      channels.push('email')
    }
    if (this.otpService?.isConfigured()) {
      channels.push('otp')
    }
    if (this.pushService?.isConfigured()) {
      channels.push('push')
    }
    return channels
  }

  /**
   * Returns the email service or throws when the email channel is not enabled.
   *
   * @returns The email service.
   * @throws NotificationException `CHANNEL_DISABLED` when email is not configured.
   */
  getEmail(): EmailService {
    if (!this.emailService) {
      throw new NotificationException('CHANNEL_DISABLED', { channel: 'email' })
    }
    if (!this.emailService.isConfigured()) {
      throw new NotificationException('CHANNEL_DISABLED', {
        channel: 'email',
        reason: 'provider_not_configured'
      })
    }
    return this.emailService
  }

  /**
   * Returns the OTP service or throws when the OTP channel is not enabled.
   *
   * @returns The OTP service.
   * @throws NotificationException `CHANNEL_DISABLED` when OTP is not configured.
   */
  getOtp(): OtpService {
    if (!this.otpService) {
      throw new NotificationException('CHANNEL_DISABLED', { channel: 'otp' })
    }
    if (!this.otpService.isConfigured()) {
      throw new NotificationException('CHANNEL_DISABLED', {
        channel: 'otp',
        reason: 'storage_not_configured'
      })
    }
    return this.otpService
  }

  /**
   * Returns the push service or throws when the push channel is not enabled.
   *
   * @returns The push service.
   * @throws NotificationException `CHANNEL_DISABLED` when push is not configured.
   */
  getPush(): PushService {
    if (!this.pushService) {
      throw new NotificationException('CHANNEL_DISABLED', { channel: 'push' })
    }
    if (!this.pushService.isConfigured()) {
      throw new NotificationException('CHANNEL_DISABLED', {
        channel: 'push',
        reason: 'provider_not_configured'
      })
    }
    return this.pushService
  }

  /**
   * Warns once per channel that is configured but cannot be used, because its provider or
   * storage reports `isConfigured() === false`. Such a channel is absent from
   * {@link NotificationService.getEnabledChannels} and refused by the accessors; without this
   * line the first sign of it would be a failed send.
   */
  onModuleInit(): void {
    if (this.emailService && !this.emailService.isConfigured()) {
      this.warnNotUsable('email', 'provider')
    }
    if (this.otpService && !this.otpService.isConfigured()) {
      this.warnNotUsable('otp', 'storage')
    }
    // A configured push provider must be usable at startup: it fails the boot instead of warning, so
    // the host does not learn push is off from a missing notification.
    if (this.pushService && !this.pushService.isConfigured()) {
      throw new NotificationException('PUSH_PROVIDER_NOT_CONFIGURED')
    }
  }

  /** Logs the not-usable warning for one channel. */
  private warnNotUsable(channel: NotificationChannel, part: 'provider' | 'storage'): void {
    logEvent(
      this.logger,
      'warn',
      NOTIFICATION_LOG_EVENTS.CHANNEL_NOT_USABLE,
      `[BYMAX_NOTIFICATION_CHANNEL_NOT_USABLE] The ${channel} channel is configured but its ${part} reports isConfigured() = false, ` +
        `so it is not enabled: check the ${part}'s credentials or environment.`
    )
  }

  /** Routes an email dispatch to `sendTemplate` (template) or `send` (raw body). */
  private async dispatchEmail(
    tenantId: string,
    raw: EmailDispatchPayload
  ): Promise<EmailDeliveryResult> {
    const email = this.getEmail()
    // A payload that is not a value at all is refused here; any other kind is answered below as a
    // payload with no body, the answer an existing caller already gets.
    if (raw === undefined || raw === null) {
      throw refuseInput('NotificationService', 'payload', 'must be an object')
    }
    // Each field of the payload is read once, here, and only the copy is used below.
    const payload = copyFields(raw, DISPATCH_EMAIL_KEYS)
    if (payload.template !== undefined) {
      const input = this.toTemplateInput(tenantId, payload.template, payload)
      return await pinOnce(email.sendTemplate(input), 'NotificationService')
    }
    if (payload.subject !== undefined && payload.html !== undefined) {
      const input = this.toSendInput(tenantId, payload.subject, payload.html, payload)
      return await pinOnce(email.send(input), 'NotificationService')
    }
    throw new NotificationException('EMAIL_MISSING_BODY', {
      hint: 'payload requires either `template` OR `{ subject, html }`'
    })
  }

  /** Routes a push dispatch to `PushService.send`, with the request's tenant. */
  private async dispatchPush(
    tenantId: string,
    payload: PushDispatchPayload
  ): Promise<PushSendResult> {
    const push = this.getPush()
    if (typeof payload !== 'object' || payload === null) {
      throw refuseInput('NotificationService', 'payload', 'must be an object')
    }
    // Each field is read once, by name, so a getter or a non-enumerable field counts as it does in
    // `PushService.send`; the tenant is the request's, never the payload's.
    const copy = copyFields(payload, [...PUSH_KEYS, 'userId', 'preference'])
    const result = await pinOnce(push.send({ ...copy, tenantId }), 'NotificationService')
    // A push a provider accepted is not refused after the fact.
    if (isAccepted(result)) {
      return accepted(result)
    }
    assertStandardRealmRoot('NotificationService')
    return result
  }

  /** Routes an OTP dispatch by `action`, defaulting to `generate`. */
  private async dispatchOtp(
    tenantId: string,
    payload: OtpDispatchPayload
  ): Promise<OtpGenerateResult | OtpVerifyResult | void> {
    const otp = this.getOtp()
    // A list is no payload either: with no `action` it would run a generate on the tenant alone.
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw refuseInput('NotificationService', 'payload', 'must be an object')
    }
    // Each field of the payload is read once, here, and only these values are used below.
    const {
      action,
      recipient,
      purpose,
      userId,
      code,
      deliverVia,
      emailTemplate,
      emailData,
      locale
    } = copyFields(payload, OTP_PAYLOAD_KEYS)
    const run = readOtpAction('NotificationService', action)
    const ref = {
      tenantId,
      recipient,
      purpose,
      ...(userId !== undefined ? { userId } : {})
    }
    const pending: Promise<OtpGenerateResult | OtpVerifyResult | void> =
      run === 'verify'
        ? otp.verify({ ...ref, code: code ?? '' })
        : run === 'consume'
          ? otp.consume(ref)
          : otp.generate({
              ...ref,
              ...(deliverVia !== undefined ? { deliverVia } : {}),
              ...(emailTemplate !== undefined ? { emailTemplate } : {}),
              ...(emailData !== undefined ? { emailData } : {}),
              ...(locale !== undefined ? { locale } : {})
            })
    // Awaited, not returned: returning a promise from an async function reads its `then`.
    const result = await pinOnce(pending, 'NotificationService')
    // A code that left by email is not refused after the fact.
    if (isAccepted(result)) {
      return accepted(result as OtpGenerateResult)
    }
    assertStandardRealmRoot('NotificationService')
    return result
  }

  /** Builds the `sendTemplate` input from a resolved template name and payload. */
  private toTemplateInput(
    tenantId: string,
    template: string,
    payload: EmailDispatchPayload
  ): EmailSendTemplateInput {
    return {
      tenantId,
      to: payload.to,
      template,
      data: payload.data ?? {},
      ...(payload.locale !== undefined ? { locale: payload.locale } : {}),
      ...this.commonEmailFields(payload)
    }
  }

  /** Builds the raw `send` input from a resolved subject/html and payload. */
  private toSendInput(
    tenantId: string,
    subject: string,
    html: string,
    payload: EmailDispatchPayload
  ): EmailSendInput {
    return {
      tenantId,
      to: payload.to,
      subject,
      html,
      ...(payload.text !== undefined ? { text: payload.text } : {}),
      ...this.commonEmailFields(payload)
    }
  }

  /** The optional envelope fields shared by both email paths. */
  private commonEmailFields(
    payload: EmailDispatchPayload
  ): Partial<
    Pick<EmailSendInput, 'from' | 'fromName' | 'replyTo' | 'tags' | 'userId' | 'preference'>
  > {
    return {
      ...(payload.from !== undefined ? { from: payload.from } : {}),
      ...(payload.fromName !== undefined ? { fromName: payload.fromName } : {}),
      ...(payload.replyTo !== undefined ? { replyTo: payload.replyTo } : {}),
      ...(payload.tags !== undefined ? { tags: payload.tags } : {}),
      ...(payload.userId !== undefined ? { userId: payload.userId } : {}),
      ...(payload.preference !== undefined ? { preference: payload.preference } : {})
    }
  }
}
