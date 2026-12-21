/**
 * @fileoverview Public transactional email service.
 * @layer application
 *
 * Wraps the configured `IEmailProvider`, adding: default header application
 * (`from` / `fromName` / `replyTo` / `tags`), an attachment-size guard, optional
 * template rendering via `IEmailTemplateRenderer` (the renderer owns HTML escaping
 * during `sendTemplate`), and fire-and-forget audit logging with recipient masking.
 *
 * Security: the email body is never logged or audited; on a provider failure the
 * underlying error reaches the audit log only — the caller receives the generic
 * `EMAIL_SEND_FAILED`. OTP codes ride inside the body, never in audit metadata.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common'

import { NOTIFICATION_ERROR_CODES } from '../../shared/constants/error-codes'
import type { NotificationErrorCode } from '../../shared/constants/error-codes'
import {
  BYMAX_NOTIFICATION_EMAIL_PROVIDER,
  BYMAX_NOTIFICATION_AUDIT_SINK,
  BYMAX_NOTIFICATION_OBSERVER,
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_TEMPLATE_RENDERER
} from '../bymax-notification.constants'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationException } from '../errors/notification-exception'
import type { EmailSendOptions, IEmailProvider } from '../interfaces/email-provider.interface'
import type { IEmailTemplateRenderer } from '../interfaces/email-template-renderer.interface'
import type {
  INotificationLogRepository,
  NotificationLogEntry
} from '../interfaces/notification-log-repository.interface'
import type {
  INotificationObserver,
  NotificationSendOutcome
} from '../interfaces/notification-observer.interface'
import { NotificationPreferencesService } from '../preferences/notification-preferences.service'
import { refusalOf } from '../preferences/preference-gate'
import { accepted, auditAfterAcceptance } from '../utils/accepted-answer'
import { writeAudit } from '../utils/audit-write'
import { AuditWriteWarning } from '../utils/audit-write-warning'
import { extractDeliveryStatus, withoutDeclaredValues } from '../utils/delivery-status'
import { startTimer } from '../utils/elapsed'
import { assertBodyParts } from '../utils/email-body'
import { attachmentBytes, readSendInput } from '../utils/email-send-input'
import { readHostName } from '../utils/host-name'
import { isLibraryError } from '../utils/is-library-error'
import { maskAddressTokens } from '../utils/mask-in-text'
import { reportSend, runInSpan } from '../utils/observe'
import { rethrowRefusal } from '../utils/provider-refusal'
import { nullProto } from '../utils/read-options'
import { assertStandardRealmRoot, checkedAwait, own, ownChecked } from '../utils/realm-root'
import { countRecipients } from '../utils/recipient-list'
import { collectErrorChainMessages, inspectErrorChain, readRedactedMessage } from '../utils/redact'
import { assertAuditUserId } from '../utils/scope-identifier'
import { assertIdentifies, assertPurpose } from '../utils/tenant-scope'
import {
  gatherRedactionValues,
  readAttachedStatus,
  unavailableStatus,
  WITHHELD_PROVIDER_TEXT
} from './email-failure'
import type {
  EmailAuditMark,
  EmailSendInput,
  EmailDeliveryResult,
  EmailSendPlatformTemplateInput,
  EmailSendTemplateInput,
  EmailTag,
  Scoped
} from './email-inputs'
import { PLATFORM_TEMPLATE_KEYS, SEND_KEYS, TEMPLATE_KEYS } from './email-send-keys'
import { findTemplateLocale, renderTemplate, resolveTemplateLocale } from './email-template'
import { templateSendInput } from './email-template-input'
import { assertAuditMark, assertDispatchHook, assertSubjectPrefix } from './email-test-marks'

export type {
  EmailAuditMark,
  EmailSendInput,
  EmailDeliveryResult,
  EmailSendPlatformTemplateInput,
  EmailSendTemplateInput
} from './email-inputs'

/** Nanoseconds in a second, to turn a high-resolution timer into the seconds a metric holds. */
const NANOSECONDS_PER_SECOND = 1_000_000_000

/** How far a send got: whether a preference refused it, or the provider was reached and answered. */
interface SendProgress {
  stage: 'before-provider' | 'skipped' | 'accepted' | 'failed'
  /** The template key of a template send, set from the input once it has been read. */
  template?: string
}

/**
 * How a send that threw ended, as the observer counts it, decided by how far it got and not by the
 * error it ended in. A message the provider accepted is `sent`, even when the audit write that
 * followed threw; a message the provider failed is `failed`, even when the audit write of that
 * failure threw too; one that never reached the provider is `rejected` when the library refused it,
 * and `failed` when something that is not the library's failed.
 *
 * @param progress - How far the send got.
 * @param error - What the send threw.
 * @returns The outcome.
 */
function sendOutcomeOf(progress: SendProgress, error: unknown): NotificationSendOutcome {
  if (progress.stage === 'accepted') {
    return 'sent'
  }
  if (progress.stage === 'failed') {
    return 'failed'
  }
  return isLibraryError(error) ? 'rejected' : 'failed'
}

/** The provider's name as text that is safe to write: bounded, escaped, `[unreadable]` when it cannot be read. */
function providerNameOf(provider: IEmailProvider): string {
  return readHostName(() => provider.name)
}

/**
 * Whether the provider says it is configured. One that throws is answered with
 * `EMAIL_PROVIDER_NOT_CONFIGURED`, its own error the cause, and never with a quieter path.
 */
function providerConfigured(provider: IEmailProvider): boolean {
  try {
    const answer: unknown = provider.isConfigured()
    // A truthy string or object is not `true`: only a boolean says whether the provider is ready.
    if (typeof answer !== 'boolean') {
      throw new NotificationException('EMAIL_PROVIDER_NOT_CONFIGURED')
    }
    return answer
  } catch (error) {
    throw new NotificationException('EMAIL_PROVIDER_NOT_CONFIGURED', undefined, { cause: error })
  }
}

export { templateSendInput }

/** Transactional email service. */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name)

  /** @internal */
  private readonly auditWarning = new AuditWriteWarning(this.logger, 'email')

  /**
   * @param options - The resolved, frozen module options.
   * @param provider - The configured email send provider.
   * @param renderer - The configured template renderer.
   * @param auditLog - The audit-log repository (no-op when none configured).
   * @param observer - The optional metrics/tracing observer.
   * @param preferences - Asked about a send that carries `preference`.
   */
  constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly options: ResolvedNotificationOptions,
    @Inject(BYMAX_NOTIFICATION_EMAIL_PROVIDER)
    private readonly provider: IEmailProvider,
    @Inject(BYMAX_NOTIFICATION_TEMPLATE_RENDERER)
    private readonly renderer: IEmailTemplateRenderer,
    @Inject(BYMAX_NOTIFICATION_AUDIT_SINK)
    private readonly auditLog: INotificationLogRepository,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_OBSERVER)
    private readonly observer?: INotificationObserver,
    @Optional()
    @Inject(NotificationPreferencesService)
    private readonly preferences?: NotificationPreferencesService
  ) {}

  /**
   * Whether the email channel is configured and its provider is ready.
   *
   * @returns `true` when both hold.
   */
  isConfigured(): boolean {
    return Boolean(this.options.email) && providerConfigured(this.provider)
  }

  /**
   * Sends an email whose subject/html/text the caller already produced.
   *
   * @param input - The message envelope and rendered body.
   * @returns The provider's message id. A send its `preference` refuses resolves with an empty
   * `messageId` and `isSkipped`.
   * @throws NotificationException `EMAIL_PROVIDER_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER`
   * (a blank tenant or one with a control character), `EMAIL_ATTACHMENTS_TOO_LARGE`,
   * `EMAIL_INVALID_RECIPIENT` (more recipients than `maxRecipients`), `EMAIL_MISSING_BODY` (an html
   * or text part that is not a string), `EMAIL_SEND_FAILED`, or `AUDIT_LOG_FAILED` (only when `audit.swallowErrors` is `false`).
   * With `preference` and the `preferences` option, also `INVALID_QUERY` (an unknown event) and
   * `PREFERENCE_STORE_UNAVAILABLE`.
   */
  send(input: EmailSendInput): Promise<EmailDeliveryResult> {
    return ownChecked(
      this.observed((progress) => this.sendUnobserved(input, progress)),
      'EmailService'
    )
  }

  /**
   * Runs one send inside the observer's span and tells it how the send ended.
   *
   * @param run - The send, which records in `progress` how far it gets.
   * @returns What the send returns.
   */
  private async observed<T extends object>(
    run: (progress: SendProgress) => Promise<T>
  ): Promise<T> {
    const progress: SendProgress = { stage: 'before-provider' }
    const started = process.hrtime.bigint()
    const seconds = (): number => Number(process.hrtime.bigint() - started) / NANOSECONDS_PER_SECOND
    const named = (): { template?: string } =>
      typeof progress.template === 'string' ? { template: progress.template } : {}
    let result: T
    try {
      result = await own(
        runInSpan(
          this.observer,
          'notification.send',
          { channel: 'email' },
          () => run(progress),
          'EmailService'
        ),
        'EmailService'
      )
    } catch (error) {
      reportSend(this.observer, {
        channel: 'email',
        outcome: sendOutcomeOf(progress, error),
        seconds: seconds(),
        ...named()
      })
      throw error
    }
    const outcome = progress.stage === 'skipped' ? 'skipped' : 'sent'
    reportSend(this.observer, { channel: 'email', outcome, seconds: seconds(), ...named() })
    return accepted(result)
  }

  /**
   * The send itself, with no observer in sight, so a template send that ends in one is reported
   * once, by the call the host made.
   *
   * @param input - The message envelope and rendered body.
   * @param progress - Where the send records how far it gets.
   * @param isRead - Whether the input has been read already, as a template send's has.
   * @param beforeDispatch - Called once, after the last refusal and just before the provider call.
   * @param isPlatform - Whether the send is the platform's own, whose `tenantId` is `null`. Only
   * `sendPlatformTemplate` sets it; every other send names a tenant.
   * @returns The provider's message id.
   */
  private async sendUnobserved(
    raw: Scoped<EmailSendInput>,
    progress: SendProgress,
    isRead = false,
    beforeDispatch?: () => void,
    isPlatform = false
  ): Promise<EmailDeliveryResult> {
    const email = this.requireEmailOptions()
    // A template send has read its input already, and adds a tag of its own to the list; the bound
    // is the caller's, so the list is not read again with that tag in it.
    const input = isRead ? raw : this.readInput(raw as EmailSendInput, progress, SEND_KEYS)
    if (!isPlatform) {
      assertIdentifies('EmailService', 'tenantId', input.tenantId)
    }
    assertAuditUserId('EmailService', input.userId)
    if (!isRead) {
      this.checkNamedMarks(input)
    }
    assertBodyParts(input.html, input.text)
    this.guardAttachmentSize(input.attachments, email.maxAttachmentBytes)
    this.guardRecipientCount(input, email.maxRecipients)
    if (input.preference !== undefined) {
      const refused = await own(this.skipped(input, input.preference, progress), 'EmailService')
      if (refused) {
        assertStandardRealmRoot('EmailService')
        return refused
      }
    }
    const sendOptions = this.buildSendOptions(input, email)
    const recipient = this.maskRecipients(input.to)
    // Every refusal above leaves nothing handed over, so the hook runs after the last of them.
    beforeDispatch?.()
    const { messageId, durationMs } = await own(
      this.deliver(sendOptions, input, recipient, progress),
      'EmailService'
    )
    const row = this.auditEntry(
      'sent',
      providerNameOf(this.provider),
      input.tenantId,
      recipient,
      input.userId,
      { messageId, durationMs, metadata: input.auditMetadata, purpose: input.auditPurpose }
    )
    const warn = (error: unknown): void => this.auditWarning.warn(error)
    await own(auditAfterAcceptance(this.audit(row), warn, 'EmailService'), 'EmailService')
    return accepted({ messageId })
  }

  /**
   * Holds the purpose and the audit mark a caller named to the rule every other one is held to. A
   * template send sets the purpose to its own template key, which is bounded where the entry is
   * recorded, so it does not come here.
   */
  private checkNamedMarks(input: Pick<EmailSendInput, 'auditPurpose' | 'auditMetadata'>): void {
    if (input.auditPurpose !== undefined) {
      assertPurpose('EmailService', input.auditPurpose)
    }
    if (input.auditMetadata !== undefined) {
      input.auditMetadata = assertAuditMark(input.auditMetadata)
    }
  }

  /**
   * Asks the user's preferences about a send that carries `preference`, and records one that is
   * refused. A template send is asked before it is rendered, on the same recipient mask.
   *
   * @returns The result of a refused send, or `undefined` when the send goes on.
   */
  private async skipped(
    input: Scoped<EmailSendInput> | Scoped<EmailSendTemplateInput>,
    preference: unknown,
    progress: SendProgress
  ): Promise<EmailDeliveryResult | undefined> {
    const refused = await own(
      refusalOf({
        service: this.preferences,
        options: this.options,
        logger: this.logger,
        preference,
        // A preference belongs to a user of a tenant: the platform's send carries none.
        tenantId: input.tenantId as string,
        channel: 'email',
        owner: 'EmailService'
      }),
      'EmailService'
    )
    if (!refused) {
      return undefined
    }
    const recipient = this.maskRecipients(input.to)
    const row = this.auditEntry(
      'skipped',
      providerNameOf(this.provider),
      input.tenantId,
      recipient,
      refused.userId,
      { purpose: 'template' in input ? input.template : input.auditPurpose }
    )
    await own(this.audit({ ...row, metadata: { event: refused.event } }), 'EmailService')
    // Only now: a refusal whose audit write rejects the send is `rejected`, not `skipped`.
    progress.stage = 'skipped'
    assertStandardRealmRoot('EmailService')
    return { messageId: '', isSkipped: true }
  }

  /**
   * Hands the message to the provider, converting any failure it raises.
   *
   * Only the provider call sits in this `try`. The success-path audit is the
   * caller's business, so an `AUDIT_LOG_FAILED` cannot be mistaken for a
   * delivery failure — and, more importantly, a `NotificationException` the
   * PROVIDER throws is converted, never rethrown as it came. A custom adapter
   * may raise one carrying its own message, details and cause, and a rethrow
   * would hand that provider-authored text to the caller even with
   * `publishProviderText: false`.
   *
   * @param sendOptions - The envelope handed to the provider.
   * @param input - The original input, for redaction values and the audit entry.
   * @param recipient - The already-masked recipient.
   * @param progress - Where the send records how far it gets.
   * @returns The provider's message id, marked as an accepted answer.
   * @throws NotificationException `EMAIL_SEND_FAILED`, carrying only what the
   * caller allows to be published.
   */
  private async deliver(
    sendOptions: EmailSendOptions,
    input: Scoped<EmailSendInput>,
    recipient: string,
    progress: SendProgress
  ): Promise<{ messageId: string; durationMs: number }> {
    let result: { messageId: string }
    const elapsed = startTimer()
    try {
      result = await checkedAwait(this.provider.send(sendOptions), 'EmailService')
      progress.stage = 'accepted'
    } catch (error) {
      // The provider refused the message as given: nothing was sent, so it is not a failed delivery.
      rethrowRefusal(error, 'EmailService')
      progress.stage = 'failed'
      const durationMs = elapsed()
      return await own(
        this.failDelivery(error, sendOptions, input, recipient, durationMs),
        'EmailService'
      )
    }
    // Read once, before the host's audit sink. From here on nothing refuses the send.
    return accepted({ messageId: result.messageId, durationMs: elapsed() })
  }

  /**
   * Answers a failed provider call: the audit row, then `EMAIL_SEND_FAILED`.
   *
   * @throws NotificationException Always.
   */
  private async failDelivery(
    error: unknown,
    sendOptions: EmailSendOptions,
    input: Scoped<EmailSendInput>,
    recipient: string,
    durationMs: number
  ): Promise<never> {
    const status = unavailableStatus(error)
    // A chain too large to examine, like a send that asked for it, publishes none of the provider's text.
    const chain = inspectErrorChain(error)
    if (input.publishProviderText === false || chain.withheld) {
      await own(this.failWithoutProviderText(error, input, recipient, durationMs), 'EmailService')
    }
    // Declared secrets plus detected body echoes: a relay that quotes the rejected content back.
    const secretValues = gatherRedactionValues(chain.parts, input.auditRedactValues, sendOptions)
    // Read once, like the text: the audit row, the error and the cause all carry these.
    const providerName = providerNameOf(this.provider)
    const text = this.auditText(error, secretValues)
    await own(
      this.audit(
        this.auditEntry('failed', providerName, input.tenantId, recipient, input.userId, {
          errorMessage: text,
          errorCode: NOTIFICATION_ERROR_CODES.EMAIL_SEND_FAILED,
          durationMs,
          metadata: input.auditMetadata,
          purpose: input.auditPurpose
        })
      ),
      'EmailService'
    )
    throw new NotificationException(
      'EMAIL_SEND_FAILED',
      { providerName },
      {
        cause: new Error(text),
        ...status
      }
    )
  }

  /** The provider's text for the audit row: secrets removed, and every address-shaped token masked. */
  private auditText(error: unknown, secretValues: readonly string[]): string {
    return maskAddressTokens(
      readRedactedMessage(error, secretValues),
      this.options.audit.maskRecipient
    )
  }

  /**
   * Renders a template (with an `en` fallback) and sends the result.
   *
   * @param input - The template name, data, and envelope. `data` is read when the template renders:
   * values the caller changes before then are rendered.
   * @returns The provider's message id.
   * @throws NotificationException `TEMPLATE_NOT_FOUND` (no template for the locale nor `en`),
   * `TEMPLATE_RENDER_FAILED` (the renderer threw), plus anything {@link EmailService.send} throws.
   */
  sendTemplate(input: EmailSendTemplateInput): Promise<EmailDeliveryResult> {
    return ownChecked(
      this.observed((progress) => this.sendTemplateUnobserved(input, progress)),
      'EmailService'
    )
  }

  /**
   * Renders a template and sends the result as the platform itself, which belongs to no tenant: the
   * audit entry carries `tenantId: null`, and a read of the platform's entries returns it where a
   * tenant's read never does. Authorization is the host's: only the platform's own code reaches it.
   *
   * It has no `tenantId` and no `preference`; a value a caller passes under either name is not
   * read. {@link EmailService.send} and {@link EmailService.sendTemplate} keep refusing a `tenantId`
   * that is not a string.
   *
   * @param input - The template name, data, and envelope.
   * @returns The provider's message id.
   * @throws NotificationException The same as {@link EmailService.sendTemplate}, except that no
   * tenant is refused.
   */
  sendPlatformTemplate(input: EmailSendPlatformTemplateInput): Promise<EmailDeliveryResult> {
    return ownChecked(
      this.observed((progress) => this.sendTemplateUnobserved(input, progress, true)),
      'EmailService'
    )
  }

  /**
   * The template send, whose last step is the unobserved send.
   *
   * @param raw - The template name, data, and envelope.
   * @param progress - Where the send records how far it gets.
   * @param isPlatform - Whether the send is the platform's own: no tenant, no preference.
   * @returns The provider's message id.
   */
  private async sendTemplateUnobserved(
    raw: EmailSendTemplateInput | EmailSendPlatformTemplateInput,
    progress: SendProgress,
    isPlatform = false
  ): Promise<EmailDeliveryResult> {
    // Read first, so nothing below touches the caller's own lists or getters.
    const input = this.readTemplateInput(raw, progress, isPlatform)
    progress.template = input.template
    if (!isPlatform) {
      assertIdentifies('EmailService', 'tenantId', input.tenantId)
    }
    assertAuditUserId('EmailService', input.userId)
    const beforeDispatch = this.checkTemplateMarks(input)
    // Refused before rendering: a template is not rendered to be thrown away.
    if (this.options.email) {
      this.guardRecipientCount(input, this.options.email.maxRecipients)
    }
    // A refused send renders nothing, and is refused for the same input a send is.
    if (input.preference !== undefined) {
      this.requireEmailOptions()
      const refused = await own(this.skipped(input, input.preference, progress), 'EmailService')
      if (refused) {
        assertStandardRealmRoot('EmailService')
        return refused
      }
    }
    const requestedLocale = input.locale ?? this.options.global.defaultLocale
    const locale = await own(
      resolveTemplateLocale(this.renderer, input.template, requestedLocale),
      'EmailService'
    )
    const rendered = await own(
      renderTemplate(this.renderer, input.template, input.data, locale, input.auditRedactValues),
      'EmailService'
    )
    const tags: EmailTag[] = [...(input.tags ?? []), { name: 'template', value: input.template }]
    return await own(
      this.sendUnobserved(
        templateSendInput(input, rendered, tags),
        progress,
        true,
        beforeDispatch,
        isPlatform
      ),
      'EmailService'
    )
  }

  /**
   * Checks the marks of a template send before it renders, so nothing is rendered for a send that
   * will be refused.
   *
   * @returns The `beforeDispatch` hook, when the send has one.
   */
  private checkTemplateMarks(
    input: Pick<EmailSendTemplateInput, 'subjectPrefix' | 'auditMetadata' | 'beforeDispatch'>
  ): (() => void) | undefined {
    if (input.subjectPrefix !== undefined) {
      assertSubjectPrefix(input.subjectPrefix)
    }
    if (input.auditMetadata !== undefined) {
      input.auditMetadata = assertAuditMark(input.auditMetadata)
    }
    return input.beforeDispatch === undefined ? undefined : assertDispatchHook(input.beforeDispatch)
  }

  /** Reads a template send's fields once; the platform's has the tenant `null` and no preference. */
  private readTemplateInput(
    raw: EmailSendTemplateInput | EmailSendPlatformTemplateInput,
    progress: SendProgress,
    isPlatform: boolean
  ): Scoped<EmailSendTemplateInput> {
    if (!isPlatform) {
      return this.readInput(raw as EmailSendTemplateInput, progress, TEMPLATE_KEYS)
    }
    const read = this.readInput(
      raw as EmailSendPlatformTemplateInput,
      progress,
      PLATFORM_TEMPLATE_KEYS
    )
    return nullProto({ ...read, tenantId: null })
  }

  /** Returns the resolved email options or throws when the channel is not configured. */
  private requireEmailOptions(): NonNullable<ResolvedNotificationOptions['email']> {
    if (!this.options.email || !providerConfigured(this.provider)) {
      throw new NotificationException('EMAIL_PROVIDER_NOT_CONFIGURED')
    }
    return this.options.email
  }

  /**
   * Throws `EMAIL_INVALID_RECIPIENT` when to, cc and bcc together address more mailboxes than
   * the channel allows. The refusal names the limit and never an address.
   */
  private guardRecipientCount(
    input: Pick<EmailSendInput, 'to' | 'cc' | 'bcc'>,
    limit: number
  ): void {
    if (
      countRecipients(input.to) + countRecipients(input.cc) + countRecipients(input.bcc) >
      limit
    ) {
      throw new NotificationException('EMAIL_INVALID_RECIPIENT', {
        reason: 'too_many_recipients',
        limit
      })
    }
  }

  /**
   * Reads the caller's input once. The library's own refusal of a field of the wrong kind passes
   * as it is; an input that cannot be read at all (a getter that throws) is a failed send whose
   * cause is the caller's error.
   */
  private readInput<T extends object>(
    raw: T,
    progress: SendProgress,
    keys: readonly (keyof T & string)[]
  ): T {
    try {
      return readSendInput(raw, keys)
    } catch (error) {
      if (isLibraryError(error)) {
        throw error
      }
      progress.stage = 'failed'
      throw new NotificationException(
        'EMAIL_SEND_FAILED',
        { providerName: providerNameOf(this.provider) },
        { cause: error }
      )
    }
  }

  /** Throws `EMAIL_ATTACHMENTS_TOO_LARGE` when the attachments exceed the byte budget. */
  private guardAttachmentSize(
    attachments: EmailSendOptions['attachments'],
    maxBytes: number
  ): void {
    if (!attachments) {
      return
    }
    const totalBytes = attachments.reduce((sum, { content }) => sum + attachmentBytes(content), 0)
    if (totalBytes > maxBytes) {
      throw new NotificationException('EMAIL_ATTACHMENTS_TOO_LARGE', {
        totalBytes,
        limit: maxBytes
      })
    }
  }

  /** Applies channel defaults and concatenates default + caller tags. */
  private buildSendOptions(
    input: Omit<EmailSendInput, 'tenantId' | 'preference'>,
    email: NonNullable<ResolvedNotificationOptions['email']>
  ): EmailSendOptions {
    const fromName = input.fromName ?? email.defaultFromName
    const replyTo = input.replyTo ?? email.defaultReplyTo
    // No prototype: a field that is not set is absent for the provider too, and does not answer
    // with a key planted on the realm root.
    return nullProto({
      to: input.to,
      from: input.from ?? email.defaultFrom,
      subject: input.subject,
      html: input.html,
      tags: [...email.defaultTags, ...(input.tags ?? [])],
      ...(fromName !== undefined ? { fromName } : {}),
      ...(replyTo !== undefined ? { replyTo } : {}),
      ...(input.text !== undefined ? { text: input.text } : {}),
      ...(input.cc !== undefined ? { cc: input.cc } : {}),
      ...(input.bcc !== undefined ? { bcc: input.bcc } : {}),
      ...(input.attachments !== undefined ? { attachments: input.attachments } : {}),
      ...(input.auditRedactValues !== undefined ? { redactValues: input.auditRedactValues } : {}),
      ...(input.publishProviderText !== undefined
        ? { publishProviderText: input.publishProviderText }
        : {})
    })
  }

  /**
   * Whether a send of `template` for `locale` would find it: the requested locale, else `en`,
   * probed in that order exactly as {@link EmailService.sendTemplate} does.
   *
   * @param template - The template name.
   * @param locale - The requested locale.
   * @returns `true` when the renderer has the template for the locale or for `en`.
   * @internal
   */
  async resolvesTemplate(template: string, locale: string): Promise<boolean> {
    return (
      (await own(findTemplateLocale(this.renderer, template, locale), 'EmailService')) !== undefined
    )
  }

  /** Builds an audit entry with the recipient already masked. */
  private auditEntry(
    verb: NotificationLogEntry['verb'],
    providerName: string,
    tenantId: string | null,
    recipient: string,
    userId: string | undefined,
    extra: {
      messageId?: string
      errorMessage?: string
      errorCode?: NotificationErrorCode
      durationMs?: number
      status?: number
      enhanced?: string
      metadata?: EmailAuditMark | undefined
      purpose?: string | undefined
    }
  ): NotificationLogEntry {
    return {
      timestamp: Date.now(),
      tenantId,
      channel: 'email',
      verb,
      recipient,
      providerName,
      ...(extra.messageId !== undefined ? { messageId: extra.messageId } : {}),
      ...(extra.errorMessage !== undefined ? { errorMessage: extra.errorMessage } : {}),
      ...(extra.errorCode !== undefined ? { errorCode: extra.errorCode } : {}),
      ...(extra.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
      ...(extra.status !== undefined ? { deliveryStatus: extra.status } : {}),
      ...(extra.enhanced !== undefined ? { deliveryEnhancedStatus: extra.enhanced } : {}),
      ...(userId !== undefined ? { userId } : {}),
      ...(extra.purpose !== undefined ? { purpose: extra.purpose } : {}),
      ...(extra.metadata !== undefined ? { metadata: { ...extra.metadata } } : {})
    }
  }

  /** Writes an audit entry, swallowing failures unless `audit.swallowErrors` is `false`. */
  private audit(entry: NotificationLogEntry): Promise<void> {
    return ownChecked(
      writeAudit(
        () => this.auditLog.create(entry),
        this.options.audit.swallowErrors,
        (error) => {
          this.auditWarning.warn(error)
        },
        'EmailService'
      )
    )
  }

  /** Masks the recipient(s) per `audit.maskRecipient`, joining an array with `', '`. */
  private maskRecipients(to: string | string[]): string {
    const mask = this.options.audit.maskRecipient
    return Array.isArray(to) ? to.map((recipient) => mask(recipient)).join(', ') : mask(to)
  }

  /**
   * Fails a send whose caller forbade publishing provider-authored text.
   *
   * Nothing the provider wrote is carried: no `cause`, and no provider message
   * in the audit entry. Redaction could not honour the promise — it removes the
   * shapes it predicts, and an echo in another transfer encoding defeats every
   * declared value — so the failure publishes only the reply codes a fixed
   * grammar can express, which are independent of whatever the body held.
   *
   * @param error - The provider failure, read but never surfaced.
   * @param input - The send input, for the tenant and user recorded in the audit.
   * @param recipient - The already-masked recipient.
   * @param durationMs - How long the provider call took.
   * @throws NotificationException Always — `EMAIL_SEND_FAILED` carrying the codes only.
   */
  private async failWithoutProviderText(
    error: unknown,
    input: Scoped<EmailSendInput>,
    recipient: string,
    durationMs: number
  ): Promise<never> {
    const status = withoutDeclaredValues(
      readAttachedStatus(error) ?? extractDeliveryStatus(collectErrorChainMessages(error)),
      input.auditRedactValues
    )
    const providerName = providerNameOf(this.provider)
    await own(
      this.audit(
        this.auditEntry('failed', providerName, input.tenantId, recipient, input.userId, {
          errorMessage: WITHHELD_PROVIDER_TEXT,
          errorCode: NOTIFICATION_ERROR_CODES.EMAIL_SEND_FAILED,
          durationMs,
          metadata: input.auditMetadata,
          purpose: input.auditPurpose,
          ...status
        })
      ),
      'EmailService'
    )
    throw new NotificationException(
      'EMAIL_SEND_FAILED',
      { providerName, ...status },
      unavailableStatus(error)
    )
  }
}
