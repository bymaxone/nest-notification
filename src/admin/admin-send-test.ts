/**
 * @fileoverview The one send of the admin subpath: a template to the administrator's own address,
 * marked as a test, at most once per cooldown per administrator.
 * @layer admin
 */

import { NoOpNotificationLogRepository, NotificationException } from '@bymax-one/nest-notification'
import type {
  EmailService,
  INotificationLogRepository,
  NotificationErrorCode
} from '@bymax-one/nest-notification'

import { assertSingleMailbox } from '../server/utils/recipient-list'
import { withDeadline } from './admin-deadline'
import type { Deadline } from './admin-deadline'
import type { ResolvedAdminOptions } from './admin-options'
import {
  assertActorUserId,
  assertKey,
  assertTenantId,
  checkVariables,
  invalidField,
  resolveLocale
} from './admin-validation'
import { TEST_SUBJECT_PREFIX } from './admin.constants'
import type { AdminSendTestInput, AdminSendTestResult } from './admin.types'
import { testSendKey } from './test-send-throttle'
import type { ITestSendThrottle } from './test-send-throttle'

/** What a test send needs from the module. */
export interface SendTestSources {
  readonly options: ResolvedAdminOptions
  readonly email: EmailService | null
  readonly logRepository: INotificationLogRepository | null
  readonly defaultLocale: string
}

/**
 * The refusals of the email service that are raised before anything is handed to the provider, so
 * the slot can be given back: no message left. Any other outcome, a provider failure included, may
 * have been accepted by the relay, so the slot stays held.
 */
const REFUSED_BEFORE_DISPATCH: ReadonlySet<string> = new Set<NotificationErrorCode>([
  'notification.invalid_query',
  'notification.invalid_scope_identifier',
  'notification.email_invalid_recipient',
  'notification.template_not_found',
  'notification.template_render_failed',
  'notification.email_provider_not_configured',
  'notification.channel_disabled',
  'notification.email_missing_body'
])

/** One test send after its checks. */
interface CheckedSend {
  readonly tenantId: string
  readonly actorUserId: string
  readonly to: string
  readonly key: string
  readonly locale: string
  readonly data: Record<string, string>
}

/** Reads each field once, then checks them in the order of the contract. */
function checkInput(raw: unknown, defaultLocale: string): CheckedSend {
  if (typeof raw !== 'object' || raw === null) {
    throw invalidField('input')
  }
  const tenantId = Reflect.get(raw, 'tenantId')
  const actorUserId = Reflect.get(raw, 'actorUserId')
  const to = Reflect.get(raw, 'to')
  const key = Reflect.get(raw, 'key')
  const locale = Reflect.get(raw, 'locale')
  const variables = Reflect.get(raw, 'variables')
  const checkedTenant = assertTenantId(tenantId)
  const checkedActor = assertActorUserId(actorUserId)
  // Stryker disable next-line StringLiteral: any text without an '@' is refused by assertSingleMailbox exactly as '' is, so no test can tell the fallback apart
  const address = typeof to === 'string' ? to.trim() : ''
  assertSingleMailbox(address)
  return {
    tenantId: checkedTenant,
    actorUserId: checkedActor,
    to: address,
    key: assertKey('key', key),
    locale: resolveLocale(locale, defaultLocale),
    data: Object.fromEntries(checkVariables(variables))
  }
}

/** Whether the audit repository can hold the entry of a send. */
function isAuditing(repository: INotificationLogRepository | null): boolean {
  return repository !== null && !(repository instanceof NoOpNotificationLogRepository)
}

/** Gives the slot back; a failure here must not hide the refusal that caused it. */
async function giveBack(
  deadline: Deadline,
  store: ITestSendThrottle,
  key: string,
  token: string
): Promise<void> {
  try {
    await deadline.step(() => store.release(key, token))
  } catch {
    // The slot lapses with its ttl; the caller is told the refusal, not this.
  }
}

/** Takes the slot of one administrator, or says how long to wait. */
async function takeSlot(
  deadline: Deadline,
  options: NonNullable<ResolvedAdminOptions['testSend']>,
  key: string
): Promise<string> {
  const holder = await deadline.step(() => options.store.tryAcquire(key, options.cooldownSeconds))
  if (holder === null) {
    throw new NotificationException('TEST_SEND_COOLDOWN_ACTIVE', {
      retryAfterSeconds: options.cooldownSeconds
    })
  }
  if (typeof holder !== 'string' || holder === '') {
    throw new NotificationException('STORE_UNAVAILABLE', { reason: 'invalid_answer' })
  }
  return holder
}

/**
 * Sends one template to one address as a test.
 * @param sources - The module's pieces.
 * @param raw - The caller's input; each field is read once.
 * @throws NotificationException `TEST_SEND_NOT_CONFIGURED`, `INVALID_QUERY`, `LIMIT_EXCEEDED`,
 *   `EMAIL_INVALID_RECIPIENT`, `TEST_SEND_COOLDOWN_ACTIVE`, `STORE_UNAVAILABLE`, and whatever
 *   `EmailService.sendTemplate` throws.
 */
export async function sendTest(
  sources: SendTestSources,
  raw: AdminSendTestInput
): Promise<AdminSendTestResult> {
  const { testSend } = sources.options
  if (testSend === null || !isAuditing(sources.logRepository)) {
    throw new NotificationException('TEST_SEND_NOT_CONFIGURED')
  }
  const email = sources.email
  if (email === null) {
    throw new NotificationException('EMAIL_PROVIDER_NOT_CONFIGURED')
  }
  const send = checkInput(raw, sources.defaultLocale)
  const slot = testSendKey(send.tenantId, send.actorUserId)
  return withDeadline(sources.options.timeoutMs, async (deadline) => {
    const token = await takeSlot(deadline, testSend, slot)
    try {
      const result = await deadline.step(() =>
        email.sendTemplate({
          tenantId: send.tenantId,
          to: send.to,
          template: send.key,
          data: send.data,
          locale: send.locale,
          userId: send.actorUserId,
          subjectPrefix: TEST_SUBJECT_PREFIX,
          auditMetadata: { isTest: true }
        })
      )
      return { messageId: result.messageId }
    } catch (error) {
      if (error instanceof NotificationException && REFUSED_BEFORE_DISPATCH.has(error.code)) {
        await giveBack(deadline, testSend.store, slot, token)
      }
      throw error
    }
  })
}
