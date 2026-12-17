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
  if (typeof to !== 'string') {
    throw new NotificationException('EMAIL_INVALID_RECIPIENT', { reason: 'not_a_single_mailbox' })
  }
  const address = to.trim()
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

/**
 * Gives the slot back; a failure here must not hide the refusal that caused it. It runs outside the
 * deadline: a send refused after the time ran out has left nothing, and its slot goes back too.
 */
async function giveBack(store: ITestSendThrottle, key: string, token: string): Promise<void> {
  try {
    await store.release(key, token)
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

/** How far a test send got: whether the message was handed to the provider. */
interface Progress {
  isDispatching: boolean
}

/** What a send under a slot works on. */
interface SlotWork {
  readonly email: EmailService
  readonly store: ITestSendThrottle
  readonly key: string
  readonly send: CheckedSend
}

/** Whether nothing left the library, so the slot can be given back. */
function isRefusedBeforeDispatch(error: unknown, progress: Progress): boolean {
  return (
    error instanceof NotificationException &&
    (REFUSED_BEFORE_DISPATCH.has(error.code) ||
      (error.code === 'notification.store_unavailable' && !progress.isDispatching))
  )
}

/** Takes the slot, sends, and gives the slot back when the send was refused before dispatch. */
async function sendUnderSlot(
  deadline: Deadline,
  work: SlotWork,
  progress: Progress,
  testSend: NonNullable<ResolvedAdminOptions['testSend']>
): Promise<AdminSendTestResult> {
  const { email, send } = work
  const token = await takeSlot(deadline, testSend, work.key)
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
        auditMetadata: { isTest: true },
        beforeDispatch: () => {
          deadline.assertOpen()
          progress.isDispatching = true
        }
      })
    )
    return { messageId: result.messageId }
  } catch (error) {
    if (isRefusedBeforeDispatch(error, progress)) {
      await giveBack(work.store, work.key, token)
    }
    throw error
  }
}

/**
 * Sends one template to one address as a test.
 * @param sources - The module's pieces.
 * @param raw - The caller's input; each field is read once.
 * @throws NotificationException `TEST_SEND_NOT_CONFIGURED`, `INVALID_QUERY`, `LIMIT_EXCEEDED`,
 *   `EMAIL_INVALID_RECIPIENT`, `TEST_SEND_COOLDOWN_ACTIVE`, `TEST_SEND_TIMED_OUT`, `STORE_UNAVAILABLE`, and whatever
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
  const progress: Progress = { isDispatching: false }
  try {
    return await withDeadline(sources.options.timeoutMs, (deadline) =>
      sendUnderSlot(deadline, { email, store: testSend.store, key: slot, send }, progress, testSend)
    )
  } catch (error) {
    // The relay call was handed over and the time ran out: nothing says whether the mail left.
    if (
      progress.isDispatching &&
      error instanceof NotificationException &&
      error.code === 'notification.store_unavailable'
    ) {
      throw new NotificationException('TEST_SEND_TIMED_OUT')
    }
    throw error
  }
}
