/**
 * @fileoverview Public OTP lifecycle service — the library's security core.
 * @layer application
 *
 * Two atomic guarantees are enforced here and never weakened:
 *
 * 1. **Atomic attempt counting** — the per-OTP attempt counter is mutated ONLY by
 *    `storage.consumeAttempt` (a Redis Lua script / a single synchronous Map op).
 *    The service never does its own `get`+`update` to increment.
 * 2. **Atomic cooldown with release-on-failure** — `generate` claims the resend
 *    cooldown with `storage.tryAcquireCooldown` (`SET NX EX`) BEFORE issuing a code,
 *    and releases it (plus deletes the orphan OTP) if persistence OR delivery fails,
 *    so a storage outage or a bounced email never locks the user out and concurrent
 *    resends cannot both reset the counter.
 *
 * The plaintext code never leaves storage: it is never logged, never placed in an
 * audit entry, and `getStatus` never returns it. Verification compares in constant
 * time via `safeCompare`.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { OnModuleInit } from '@nestjs/common'

import {
  BYMAX_NOTIFICATION_AUDIT_SINK,
  BYMAX_NOTIFICATION_OBSERVER,
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_OTP_STORAGE
} from '../bymax-notification.constants'
import type { ResolvedNotificationOptions, ResolvedOtpOptions } from '../config/resolved-options'
import { CANONICAL_EMAIL_TEMPLATES } from '../constants/canonical-templates'
import { NOTIFICATION_LOG_EVENTS } from '../constants/log-events.constants'
import { NotificationException } from '../errors/notification-exception'
import type {
  INotificationLogRepository,
  NotificationLogEntry,
  NotificationLogVerb
} from '../interfaces/notification-log-repository.interface'
import type { OtpPurposeConfig } from '../interfaces/notification-module-options.interface'
import type { INotificationObserver } from '../interfaces/notification-observer.interface'
import type { IOtpStorage, OtpEntry, OtpVerifyResult } from '../interfaces/otp-storage.interface'
import { accepted, auditAfterAcceptance } from '../utils/accepted-answer'
import { writeAudit } from '../utils/audit-write'
import { AuditWriteWarning } from '../utils/audit-write-warning'
import { generateOtpCode } from '../utils/code-generator'
import { clampRemaining, cooldownExpiresAt, toRetryAfterHeader } from '../utils/cooldown-helpers'
import { releaseCooldownAfterRefusal } from '../utils/cooldown-release'
import { readHostName, textOfHostName } from '../utils/host-name'
import { logEvent } from '../utils/log-event'
import { loggableError } from '../utils/loggable-error'
import { maskAddressTokens, maskExact } from '../utils/mask-in-text'
import { matchesStoredCode } from '../utils/matches-stored-code'
import { frozenCopy, otpEventOf, reportOtp, runInSpan } from '../utils/observe'
import { carriesFailures, countAttempt } from '../utils/otp-failure-count'
import { outgoingError } from '../utils/outgoing-error'
import { nullProto } from '../utils/read-options'
import { assertStandardRealmRoot, checkedAwait, own, ownChecked } from '../utils/realm-root'
import { normalizeRecipient } from '../utils/recipient'
import { assertSingleMailbox } from '../utils/recipient-list'
import { attachCauseIfAbsent, readRedactedMessage } from '../utils/redact'
import { releaseStored } from '../utils/release-stored'
import { withStorageFailures } from '../utils/storage-failures'
import { causeOf, storageCauseOf } from '../utils/store-error-cause'
import { assertIdentifies, assertPurpose, assertRegisteredPurpose } from '../utils/tenant-scope'
import { EmailService } from './email.service'
import type { EmailSendTemplateInput } from './email.service'
import { readGenerateInput, readRefInput, readVerifyInput } from './otp-generate-input'

/** Milliseconds in one second. */
const MS_PER_SECOND = 1000
/** Seconds in one minute — used to derive `expiresInMinutes` for the OTP email. */
const SECONDS_PER_MINUTE = 60
/** Default template name used when the caller does not name one. */
const DEFAULT_OTP_TEMPLATE = CANONICAL_EMAIL_TEMPLATES.OTP_CODE
/** Log code of the warning for an OTP channel whose default email template cannot be found. */
const TEMPLATE_WARNING_CODE = 'BYMAX_NOTIFICATION_OTP_TEMPLATE_NOT_RESOLVED'
/** Common `(tenant, recipient, purpose)` reference shared by every OTP operation. */
interface OtpRecipientRef {
  tenantId: string
  recipient: string
  purpose: string
  /** Associated user id, recorded in the audit entry. */
  userId?: string
}

/** Input for {@link OtpService.generate} / {@link OtpService.resend}. */
export interface OtpGenerateInput extends OtpRecipientRef {
  /** `'email'` delivers via {@link EmailService}; `'manual'` lets the caller deliver. */
  deliverVia?: 'email' | 'manual'
  /** Template to render for email delivery. Default: `'otp_code'`. */
  emailTemplate?: string
  /** Extra template variables merged under the auto-injected `{ code, expiresInMinutes, purpose }`. */
  emailData?: Record<string, unknown>
  /** Email locale. */
  locale?: string
}

/** Input for {@link OtpService.verify}. */
export interface OtpVerifyInput extends OtpRecipientRef {
  code: string
}

/** Input for {@link OtpService.consume}. */
export type OtpConsumeInput = OtpRecipientRef

/** Input for {@link OtpService.getStatus}. */
export interface OtpStatusInput {
  tenantId: string
  recipient: string
  purpose: string
}

/** Result of a successful {@link OtpService.generate}. */
export interface OtpGenerateResult {
  /** When the code stops being valid, in epoch milliseconds. */
  expiresAt: number
  cooldownSeconds: number
  /**
   * When the next code may be requested for this recipient and purpose, in epoch milliseconds: the
   * moment the cooldown was taken plus `cooldownSeconds`. A client can show a countdown from it
   * without keeping its own clock of the request.
   */
  resendAvailableAt: number
}

/** Result of {@link OtpService.getStatus} — never carries the plaintext code. */
export interface OtpStatusResult {
  exists: boolean
  expiresAt?: number
  attempts?: number
  maxAttempts?: number
  cooldownSeconds: number
  validated?: boolean
}

/** The boundary a refusal raised by this service names. */
const OWNER = 'OtpService'

/** OTP generation, verification, consumption, and status. */
@Injectable()
export class OtpService implements OnModuleInit {
  private readonly logger = new Logger(OtpService.name)
  private warnedFailuresNotCarried = false
  /** The store every operation goes through: an outage of it answers 503. */
  private readonly storage: IOtpStorage

  /** @internal */
  private warnedTemplate = false
  /** @internal */
  private readonly auditWarning = new AuditWriteWarning(this.logger, 'otp')

  /**
   * @param options - The resolved, frozen module options.
   * @param storage - The configured OTP storage.
   * @param auditLog - The audit-log repository (no-op when none configured).
   * @param emailService - The email service; present only when the email channel is configured.
   */
  constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly options: ResolvedNotificationOptions,
    @Inject(BYMAX_NOTIFICATION_OTP_STORAGE)
    store: IOtpStorage,
    @Inject(BYMAX_NOTIFICATION_AUDIT_SINK)
    private readonly auditLog: INotificationLogRepository,
    @Optional()
    @Inject(EmailService)
    private readonly emailService?: EmailService,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_OBSERVER)
    private readonly observer?: INotificationObserver
  ) {
    // A one-time code that several concurrent verifications can each accept is not one-time, and
    // a storage that cannot compare-and-delete atomically would keep that race without a sign.
    if (options.otp?.consumeOnVerify && store.deleteIfCode === undefined) {
      throw new Error(
        `[BymaxNotificationModule] otp.consumeOnVerify requires an IOtpStorage that implements ` +
          `deleteIfCode (the ${readHostName(() => store.name)} storage does not); implement it, or set consumeOnVerify to false`
      )
    }
    this.storage = withStorageFailures(store)
  }

  /**
   * Whether the OTP channel is configured and its storage is ready.
   *
   * @returns `true` when both hold.
   */
  isConfigured(): boolean {
    return Boolean(this.options.otp) && this.storage.isConfigured()
  }

  /**
   * Generates, persists, and (optionally) delivers an OTP by email.
   *
   * @param input - The recipient, purpose, and delivery options.
   * @returns The expiry timestamp and the resend cooldown length.
   * @throws NotificationException `OTP_STORAGE_NOT_CONFIGURED`, `OTP_COOLDOWN_ACTIVE`,
   * `OTP_EMAIL_DELIVERY_NOT_CONFIGURED`, or a persistence/delivery error, after releasing the lock.
   */
  generate(raw: OtpGenerateInput): Promise<OtpGenerateResult> {
    return ownChecked(this.generateChecked(raw))
  }

  private async generateChecked(raw: OtpGenerateInput): Promise<OtpGenerateResult> {
    assertStandardRealmRoot(OWNER)
    const input = readGenerateInput(raw)
    const otp = this.requireOtpOptions()
    this.assertScope(input)
    const scope = this.keyed(input)
    this.assertDeliverable(input, otp.digestCode)
    this.assertMailbox(input)
    const cfg = otp.resolveForPurpose(input.purpose)
    await own(this.acquireCooldownOrThrow(scope, cfg.resendCooldownSeconds))
    await own(this.assertRealmOrRelease(scope))
    const code = generateOtpCode(cfg.length, cfg.codeType)
    const issuedAt = Date.now()
    const expiresAt = issuedAt + cfg.ttlSeconds * MS_PER_SECOND
    const entry: OtpEntry = {
      // What the store holds is the digest when a secret is configured; the delivery
      // carries the plaintext code the recipient has to type.
      code: otp.digestCode ? otp.digestCode(code) : code,
      expiresAt,
      attempts: 0,
      maxAttempts: cfg.maxAttempts
    }
    await own(this.persistAndDeliver(input, scope, code, entry, cfg))
    reportOtp(this.observer, { event: 'issued' })
    const answer = {
      expiresAt,
      cooldownSeconds: cfg.resendCooldownSeconds,
      resendAvailableAt: issuedAt + cfg.resendCooldownSeconds * MS_PER_SECOND
    }
    const row = this.otpAuditEntry('generated', scope, undefined)
    if (this.deliveryOf(input) === 'email') {
      // The provider accepted the code: from here on a changed realm does not refuse the call.
      const warn = (error: unknown): void => this.auditWarning.warn(error)
      await own(auditAfterAcceptance(own(this.audit(row)), warn, OWNER))
      return accepted(answer)
    }
    await own(this.audit(row))
    assertStandardRealmRoot(OWNER)
    return answer
  }

  /**
   * Verifies a guessed code against the stored OTP (constant-time).
   *
   * @param input - The recipient, purpose, and guessed code.
   * @returns The discriminated verification result.
   * @throws NotificationException `OTP_STORAGE_NOT_CONFIGURED` when the channel is absent.
   */
  verify(input: OtpVerifyInput): Promise<OtpVerifyResult> {
    return ownChecked(this.verifyObserved(input))
  }

  /** The verification inside the observer's span, reported, with the realm checked before the return. */
  private async verifyObserved(input: OtpVerifyInput): Promise<OtpVerifyResult> {
    const result = await own(
      runInSpan(this.observer, 'notification.otp.verify', { channel: 'otp' }, () =>
        this.verifyUnobserved(input)
      )
    )
    reportOtp(this.observer, { event: otpEventOf(result) })
    assertStandardRealmRoot(OWNER)
    return { ...result }
  }

  /**
   * The verification itself, with no observer in sight.
   *
   * @param input - The recipient, purpose and the code to check.
   * @returns Whether the code is valid, and why not when it is not.
   */
  private async verifyUnobserved(raw: OtpVerifyInput): Promise<OtpVerifyResult> {
    assertStandardRealmRoot(OWNER)
    const input = readVerifyInput(raw)
    try {
      return frozenCopy(await own(this.verifyChecked(input)))
    } catch (error) {
      // Whatever the store raised leaves the way a failed generate's does, with the guess removed.
      throw outgoingError(error, [input.code], true)
    }
  }

  /** The verification, whose failures {@link OtpService.verifyUnobserved} cleans. */
  private async verifyChecked(input: OtpVerifyInput): Promise<OtpVerifyResult> {
    const otp = this.requireOtpOptions()
    this.assertScope(input)
    const scope = this.keyed(input)
    const cfg = otp.resolveForPurpose(scope.purpose)
    // The stored count is the only thing that outlives a code, so it alone decides whether the
    // recipient is locked out, and the lockout ends when the counter lapses. The attempt is
    // counted before the code is compared: the increment is atomic, so guesses that arrive
    // together each get their own number and only those within the ceiling are compared. An
    // attempt is counted only while a code is live.
    const attempt = await own(countAttempt(this.storage, scope, cfg.ttlSeconds))
    assertStandardRealmRoot(OWNER)
    if (attempt === null) {
      return await own(this.rejectNotFound(scope))
    }
    if (attempt !== undefined && !(attempt <= cfg.maxAttempts)) {
      return await own(this.rejectMaxAttempts(scope))
    }
    const result = await this.storage.consumeAttempt(scope.tenantId, scope.recipient, scope.purpose)
    assertStandardRealmRoot(OWNER)
    if (result.status === 'not_found') {
      return await own(this.rejectNotFound(scope))
    }
    if (result.status === 'max_attempts') {
      return await own(this.rejectMaxAttempts(scope))
    }
    const { entry } = result
    if (!(entry.attempts <= entry.maxAttempts)) {
      return await own(this.rejectMaxAttempts(scope))
    }
    if (!matchesStoredCode(entry.code, scope.code, otp.digestCode)) {
      return await own(this.rejectInvalidCode(scope, entry, attempt, cfg.maxAttempts))
    }
    const lost = await own(this.lostConsume(scope, entry.code, otp.consumeOnVerify))
    assertStandardRealmRoot(OWNER)
    if (lost) {
      return await own(this.rejectNotFound(scope))
    }
    await this.storage.clearFailures?.(scope.tenantId, scope.recipient, scope.purpose)
    await own(this.finalizeVerifySuccess(scope, entry, otp.consumeOnVerify))
    return nullProto<OtpVerifyResult>({ valid: true })
  }

  /**
   * Deletes an OTP and clears its resend cooldown. Idempotent.
   *
   * @param input - The recipient and purpose.
   * @throws NotificationException `OTP_STORAGE_NOT_CONFIGURED` when the channel is absent.
   */
  consume(raw: OtpConsumeInput): Promise<void> {
    return ownChecked(this.consumeChecked(raw))
  }

  private async consumeChecked(raw: OtpConsumeInput): Promise<void> {
    const input = readRefInput(raw)
    this.requireOtpOptions()
    this.assertScope(input)
    const scope = this.keyed(input)
    await this.storage.delete(scope.tenantId, scope.recipient, scope.purpose)
    await this.storage.clearCooldown(scope.tenantId, scope.recipient, scope.purpose)
    await this.storage.clearFailures?.(scope.tenantId, scope.recipient, scope.purpose)
  }

  /**
   * Explicit resend — a functional alias of {@link OtpService.generate}.
   *
   * @param input - The recipient, purpose, and delivery options.
   * @returns The expiry timestamp and the resend cooldown length.
   */
  resend(input: OtpGenerateInput): Promise<OtpGenerateResult> {
    return this.generate(input)
  }

  /**
   * Returns the current OTP status without ever exposing the plaintext code.
   *
   * @param input - The recipient and purpose.
   * @returns Existence, expiry, attempt counters, validated flag, and cooldown.
   */
  getStatus(raw: OtpStatusInput): Promise<OtpStatusResult> {
    return ownChecked(this.statusChecked(raw))
  }

  private async statusChecked(raw: OtpStatusInput): Promise<OtpStatusResult> {
    const input = readRefInput(raw)
    this.assertScope(input)
    const scope = this.keyed(input)
    // One await at a time, each checked by the wrapper: `Promise.all` reads `then` of the realm.
    const entry = await this.storage.get(scope.tenantId, scope.recipient, scope.purpose)
    const answer = await this.storage.getCooldown(scope.tenantId, scope.recipient, scope.purpose)
    const cooldownSeconds = clampRemaining(answer)
    assertStandardRealmRoot(OWNER)
    if (!entry) {
      return { exists: false, cooldownSeconds }
    }
    return {
      exists: true,
      expiresAt: entry.expiresAt,
      attempts: entry.attempts,
      maxAttempts: entry.maxAttempts,
      cooldownSeconds,
      ...(entry.validated !== undefined ? { validated: entry.validated } : {})
    }
  }

  /** Acquires the cooldown lock or throws `OTP_COOLDOWN_ACTIVE` with retry hints. */
  private async acquireCooldownOrThrow(
    ref: OtpRecipientRef,
    cooldownSeconds: number
  ): Promise<void> {
    let hasCooldownLock: boolean
    try {
      hasCooldownLock = await this.storage.tryAcquireCooldown(
        ref.tenantId,
        ref.recipient,
        ref.purpose,
        cooldownSeconds
      )
    } catch (error) {
      // A refusal of the realm comes after the store took the lock: give it back, as the check that
      // follows a successful acquire does, so the recipient is not locked out of generating.
      await own(releaseCooldownAfterRefusal(this.storage, ref, error))
      throw error
    }
    if (hasCooldownLock) {
      return
    }
    const answer = await this.storage.getCooldown(ref.tenantId, ref.recipient, ref.purpose)
    const remainingSeconds = clampRemaining(answer)
    await own(this.audit(this.otpAuditEntry('cooldown_blocked', ref, { remainingSeconds })))
    throw new NotificationException('OTP_COOLDOWN_ACTIVE', {
      remainingSeconds,
      retryAfter: toRetryAfterHeader(remainingSeconds),
      expiresAt: cooldownExpiresAt(remainingSeconds)
    })
  }

  /**
   * Persists the OTP then delivers it, releasing the cooldown lock (and deleting the
   * orphan entry) if EITHER step fails — so a storage outage or a bounced email can
   * never leave the recipient locked out behind a cooldown with no live code. The
   * plaintext code is never placed in the failure audit entry. The original typed
   * error is re-thrown after the lock is released.
   */
  private async persistAndDeliver(
    input: OtpGenerateInput,
    scope: OtpGenerateInput,
    code: string,
    entry: OtpEntry,
    cfg: OtpPurposeConfig
  ): Promise<void> {
    try {
      await this.storage.set(scope.tenantId, scope.recipient, scope.purpose, entry)
      await own(this.deliverOtp(input, code, cfg))
    } catch (error) {
      await own(this.failedOutgoing(scope, error, code))
    }
  }

  /**
   * Releases the cooldown and the orphan entry after a failed persist or delivery, audits the
   * failure, and rejects with what the caller must see (never resolves with the `Error`: an object
   * result reads a `then` its prototype chain could hold).
   *
   * A failed cleanup supersedes the delivery error (kept as its cause when it can carry one) and
   * must NOT bypass the scrub. The scrub runs BEFORE the audit write and the rethrow, so neither
   * `errorMessage` nor the outgoing chain carries the plaintext code: an Error chain is scrubbed,
   * ANY other rejection is flattened to a redacted string.
   */
  private async failedOutgoing(
    scope: OtpGenerateInput,
    error: unknown,
    code: string
  ): Promise<never> {
    let failure: unknown = error
    try {
      await own(this.releaseOtp(scope))
    } catch (cleanupError) {
      // A failed store method arrives as `OTP_STORAGE_FAILED` or `_UNAVAILABLE` already carrying the
      // store's own error as its cause, so the delivery error goes onto that cause.
      if (!attachCauseIfAbsent(cleanupError, error)) {
        attachCauseIfAbsent(causeOf(cleanupError), error)
      }
      failure = cleanupError
    }
    const outgoing = outgoingError(failure, [code])
    await own(
      this.audit(
        this.otpAuditEntry('failed', scope, {
          // `outgoing` is already fully redacted by the scrub above; this read
          // only needs the fail-closed guard, not a second redaction pass.
          errorMessage: maskExact(
            maskAddressTokens(
              readRedactedMessage(storageCauseOf(outgoing) ?? outgoing),
              this.options.audit.maskRecipient
            ),
            scope.recipient,
            this.options.audit.maskRecipient
          )
        })
      )
    )
    throw outgoing
  }

  /**
   * Runs the two startup checks. Neither depends on the other, and neither can fail or delay
   * boot: the template check is started detached, so a renderer that never answers holds
   * nothing.
   */
  onModuleInit(): void {
    this.warnFailuresNotCarried()
    void this.warnUnresolvedDefaultTemplate()
  }

  /**
   * Warns once when the storage cannot carry failed attempts across a re-issue, naming the
   * deviation from NIST SP 800-63B-4 §3.1.3.2 and the methods that remove it.
   * @internal
   */
  private warnFailuresNotCarried(): void {
    const storage = this.storage
    if (carriesFailures(storage) || this.warnedFailuresNotCarried) {
      return
    }
    this.warnedFailuresNotCarried = true
    logEvent(
      this.logger,
      'warn',
      NOTIFICATION_LOG_EVENTS.OTP_FAILURES_NOT_CARRIED,
      `[BYMAX_NOTIFICATION_OTP_FAILURES_NOT_CARRIED] The ${readHostName(() => storage.name)} OTP storage does not implement ` +
        'getFailures, recordFailure and clearFailures, so issuing a new code gives it a fresh attempt budget; ' +
        'NIST SP 800-63B-4 §3.1.3.2 says generating a new secret SHALL NOT reset the failed authentication count. ' +
        'Implement the three optional methods to carry the count across re-issues.'
    )
  }

  /**
   * Warns once when the OTP email would fail on its first use because the renderer has no
   * `otp_code` template for the default locale or `en`. It only ever logs: it catches
   * everything, so it cannot reject, and a renderer that answers late or never leaves boot
   * untouched because the caller does not wait for it.
   * @internal
   */
  private async warnUnresolvedDefaultTemplate(): Promise<void> {
    if (this.warnedTemplate || !this.options.otp || !this.emailService) {
      return
    }
    this.warnedTemplate = true
    const locale = this.options.global.defaultLocale
    try {
      if (
        !this.emailService.isConfigured() ||
        (await this.emailService.resolvesTemplate(DEFAULT_OTP_TEMPLATE, locale))
      ) {
        return
      }
      // The fallback is `en`, so for an `en` host there is one locale to name, not two.
      const resolution =
        locale === 'en'
          ? "does not resolve for 'en'"
          : `resolves for neither '${textOfHostName(locale)}' nor 'en'`
      logEvent(
        this.logger,
        'warn',
        NOTIFICATION_LOG_EVENTS.OTP_TEMPLATE_NOT_RESOLVED,
        `[${TEMPLATE_WARNING_CODE}] The email template '${DEFAULT_OTP_TEMPLATE}' ${resolution}, ` +
          'so the first generate() that delivers by email fails with TEMPLATE_NOT_FOUND. ' +
          `Register '${DEFAULT_OTP_TEMPLATE}' in your template renderer (DefaultTemplateRenderer takes it under 'otp_code::en'). ` +
          'Ignore this line if every generate() call passes emailTemplate, if you deliver manually, ' +
          'or if your renderer loads its templates after startup.'
      )
    } catch (error) {
      logEvent(
        this.logger,
        'warn',
        NOTIFICATION_LOG_EVENTS.OTP_TEMPLATE_NOT_RESOLVED,
        `[${TEMPLATE_WARNING_CODE}] Could not check whether the email template '${DEFAULT_OTP_TEMPLATE}' resolves ` +
          '(the renderer error is in the err field); if it does not, the first generate() that delivers by email fails with TEMPLATE_NOT_FOUND.',
        loggableError(error)
      )
    }
  }

  /** How a generated code reaches the recipient: by email when asked or when an email channel exists. */
  private deliveryOf(input: OtpGenerateInput): 'email' | 'manual' {
    return input.deliverVia ?? (this.emailService ? 'email' : 'manual')
  }

  /**
   * Refuses a manual delivery while codes are stored as digests, before the cooldown is taken
   * or anything is stored. `generate` never returns the code and a digest cannot be handed to
   * a person, so the call would otherwise succeed with nothing deliverable.
   *
   * @throws NotificationException `OTP_MANUAL_DELIVERY_UNAVAILABLE`.
   */
  private assertDeliverable(
    input: OtpGenerateInput,
    digestCode: ((code: string) => string) | undefined
  ): void {
    if (digestCode && this.deliveryOf(input) !== 'email') {
      throw new NotificationException('OTP_MANUAL_DELIVERY_UNAVAILABLE', {
        remedy:
          'unset otp.codeSecret to read the code from the store, or configure an email channel and deliver by email'
      })
    }
  }

  /**
   * Refuses, before any state exists, an email delivery to a string that is not exactly one
   * mailbox: the code goes to every address the string names. A manual delivery is the
   * caller's own, so a phone number or a device id stays a valid recipient.
   *
   * @throws NotificationException `EMAIL_INVALID_RECIPIENT`.
   */
  private assertMailbox(input: OtpGenerateInput): void {
    if (this.deliveryOf(input) === 'email') {
      assertSingleMailbox(input.recipient)
    }
  }

  /** Delivers the code by email when requested; throws on failure (release is handled by the caller). */
  private async deliverOtp(
    input: OtpGenerateInput,
    code: string,
    cfg: OtpPurposeConfig
  ): Promise<void> {
    if (this.deliveryOf(input) !== 'email') {
      return
    }
    if (!this.emailService) {
      throw new NotificationException('OTP_EMAIL_DELIVERY_NOT_CONFIGURED')
    }
    await checkedAwait(this.emailService.sendTemplate(this.buildOtpEmail(input, code, cfg)), OWNER)
  }

  /**
   * The realm check after the cooldown was taken: a refusal gives the cooldown back before it is
   * thrown, since no code was stored or sent and the recipient must not be locked out of generating.
   * Only the cooldown goes: a code that is still live from an earlier generate stays.
   */
  private async assertRealmOrRelease(ref: OtpRecipientRef): Promise<void> {
    try {
      assertStandardRealmRoot(OWNER)
    } catch (error) {
      await own(releaseCooldownAfterRefusal(this.storage, ref, error))
      throw error
    }
  }

  /** Clears the cooldown and deletes the OTP — used to undo a failed delivery. */
  private async releaseOtp(ref: OtpRecipientRef): Promise<void> {
    await own(releaseStored(this.storage, ref))
  }

  /** Builds the OTP email payload with the auto-injected `{ code, expiresInMinutes, purpose }`. */
  private buildOtpEmail(
    input: OtpGenerateInput,
    code: string,
    cfg: OtpPurposeConfig
  ): EmailSendTemplateInput {
    const expiresInMinutes = Math.ceil(cfg.ttlSeconds / SECONDS_PER_MINUTE)
    return {
      tenantId: input.tenantId,
      to: input.recipient.trim(),
      template: input.emailTemplate ?? DEFAULT_OTP_TEMPLATE,
      data: { ...input.emailData, code, expiresInMinutes, purpose: input.purpose },
      // The provider receives the code inside the rendered body and may echo it
      // in an error. Declaring it covers the shapes redaction can predict; the
      // flag below covers the ones it cannot — an OTP body is a credential by
      // definition, so this path never publishes what the provider wrote.
      auditRedactValues: [code],
      publishProviderText: false,
      ...(input.locale !== undefined ? { locale: input.locale } : {}),
      ...(input.userId !== undefined ? { userId: input.userId } : {})
    }
  }

  /** Audits and returns the `not_found` verdict: no live code, or it was consumed by another call. */
  private async rejectNotFound(scope: OtpVerifyInput): Promise<OtpVerifyResult> {
    await own(this.audit(this.otpAuditEntry('failed', scope, { reason: 'not_found' })))
    return nullProto<OtpVerifyResult>({ valid: false, reason: 'not_found' })
  }

  /**
   * Audits and returns the `invalid_code` verdict, with the attempts that are left.
   *
   * @param attempt - The recipient's failure count, when the store keeps one.
   * @param ceiling - The recipient's failure budget.
   */
  private async rejectInvalidCode(
    scope: OtpVerifyInput,
    entry: OtpEntry,
    attempt: number | undefined,
    ceiling: number
  ): Promise<OtpVerifyResult> {
    await own(this.audit(this.otpAuditEntry('failed', scope, { reason: 'invalid_code' })))
    const ofCode = entry.maxAttempts - entry.attempts
    return nullProto<OtpVerifyResult>({
      valid: false,
      reason: 'invalid_code',
      // The code's own budget and the recipient's failure budget both run out; the nearer wins.
      remainingAttempts: attempt === undefined ? ofCode : Math.min(ofCode, ceiling - attempt)
    })
  }

  /** Audits and returns the `max_attempts` verdict. */
  private async rejectMaxAttempts(scope: OtpVerifyInput): Promise<OtpVerifyResult> {
    await own(
      this.audit(this.otpAuditEntry('max_attempts_exceeded', scope, { reason: 'max_attempts' }))
    )
    return nullProto<OtpVerifyResult>({ valid: false, reason: 'max_attempts' })
  }

  /**
   * With `consumeOnVerify`, removes the entry atomically while it still stores the value this
   * verification read, and reports whether another verification got there first. The one-time
   * property is decided here, not by a delete that follows: of N concurrent verifications of the
   * right code exactly one removes the entry. `storedCode` is the STORED value (the digest when
   * keyed), never the guess.
   *
   * @returns `true` when a concurrent verification consumed the code or it was regenerated.
   */
  private async lostConsume(
    scope: OtpVerifyInput,
    storedCode: string,
    consumeOnVerify: boolean
  ): Promise<boolean> {
    // Presence is guaranteed by the constructor whenever `consumeOnVerify` is set.
    const deleteIfCode = consumeOnVerify ? this.storage.deleteIfCode : undefined
    if (!deleteIfCode) {
      return false
    }
    return !(await deleteIfCode.call(
      this.storage,
      scope.tenantId,
      scope.recipient,
      scope.purpose,
      storedCode
    ))
  }

  /** Finalizes a correct verification: consume-and-clear, or mark `validated`. */
  private async finalizeVerifySuccess(
    input: OtpVerifyInput,
    entry: OtpEntry,
    consumeOnVerify: boolean
  ): Promise<void> {
    if (consumeOnVerify) {
      // The entry was already removed atomically by `deleteIfCode`.
      await this.storage.clearCooldown(input.tenantId, input.recipient, input.purpose)
    } else {
      await this.storage.update(input.tenantId, input.recipient, input.purpose, {
        ...entry,
        validated: true
      })
    }
    await own(this.audit(this.otpAuditEntry('verified', input, undefined)))
  }

  /**
   * Refuses a tenant id or recipient that identifies nobody, before any storage call.
   *
   * The reference storage already refuses these through `hashTenantRecipient`, but a
   * consumer-supplied {@link IOtpStorage} is not required to, and a blank scope would
   * then be shared by every caller that sent one.
   *
   * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` when either is blank or the purpose is not a plain name.
   */
  private assertScope(ref: OtpRecipientRef): void {
    assertIdentifies(OWNER, 'tenantId', ref.tenantId)
    assertIdentifies(OWNER, 'recipient', ref.recipient)
    assertPurpose(OWNER, ref.purpose)
    const otp = this.options.otp
    if (otp?.strictPurposes === true) {
      assertRegisteredPurpose(OWNER, ref.purpose, otp.isRegisteredPurpose)
    }
  }

  /**
   * Returns the input with its recipient replaced by the value the OTP state is keyed on.
   *
   * Every storage call and audit entry takes the result, so two spellings of one mailbox
   * share a cooldown and an attempt counter. Delivery takes the original input, trimmed:
   * the message keeps the caller's case but never its surrounding whitespace.
   */
  private keyed<T extends OtpRecipientRef>(input: T): T {
    return { ...input, recipient: normalizeRecipient(input.recipient) }
  }

  /** Returns the resolved OTP options or throws `OTP_STORAGE_NOT_CONFIGURED`. */
  private requireOtpOptions(): ResolvedOtpOptions {
    if (!this.options.otp) {
      throw new NotificationException('OTP_STORAGE_NOT_CONFIGURED')
    }
    return this.options.otp
  }

  /** Builds an OTP audit entry with the recipient masked and never the code. */
  private otpAuditEntry(
    verb: NotificationLogVerb,
    ref: OtpRecipientRef,
    metadata: Record<string, unknown> | undefined
  ): NotificationLogEntry {
    return {
      timestamp: Date.now(),
      tenantId: ref.tenantId,
      channel: 'otp',
      verb,
      recipient: this.options.audit.maskRecipient(ref.recipient),
      purpose: ref.purpose,
      providerName: this.storage.name,
      ...(ref.userId !== undefined ? { userId: ref.userId } : {}),
      ...(metadata !== undefined ? { metadata } : {})
    }
  }

  /** Writes an audit entry, swallowing failures unless `audit.swallowErrors` is `false`. */
  private audit(entry: NotificationLogEntry): Promise<void> {
    return writeAudit(
      () => this.auditLog.create(entry),
      this.options.audit.swallowErrors,
      (error) => this.auditWarning.warn(error),
      OWNER
    )
  }
}
