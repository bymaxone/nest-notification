/**
 * @fileoverview Template resolution and rendering of a template send.
 * @layer application
 */

import { CANONICAL_EMAIL_TEMPLATES } from '../constants/canonical-templates'
import { NotificationException } from '../errors/notification-exception'
import type { IEmailTemplateRenderer } from '../interfaces/email-template-renderer.interface'
import { checkedAwait, own } from '../utils/realm-root'
import { scrubValuesFromErrorChain } from '../utils/redact'

/** Locale used as the fallback when the requested locale has no template. */
const FALLBACK_LOCALE = 'en'

/** What to tell a host whose OTP email has no template: the OTP default is the one it never names. */
const OTP_TEMPLATE_REMEDY =
  "register an 'otp_code' template (for example 'otp_code::en') in your template renderer, such as " +
  'DefaultTemplateRenderer; the OTP email can use another template through the emailTemplate ' +
  'option of generate()'

/**
 * Picks the locale that has a template: the requested one, else `en`. Answers `undefined` when
 * neither has it. The one probe behind both a send and the startup check, so the two cannot
 * disagree.
 */
export async function findTemplateLocale(
  renderer: IEmailTemplateRenderer,
  template: string,
  locale: string
): Promise<string | undefined> {
  if (await checkedAwait(renderer.hasTemplate(template, locale), 'EmailService')) {
    return locale
  }
  if (await checkedAwait(renderer.hasTemplate(template, FALLBACK_LOCALE), 'EmailService')) {
    return FALLBACK_LOCALE
  }
  return undefined
}

/** Picks the locale that has a template, falling back to `en`, else throws `TEMPLATE_NOT_FOUND`. */
export async function resolveTemplateLocale(
  renderer: IEmailTemplateRenderer,
  template: string,
  locale: string
): Promise<string> {
  const found = await own(findTemplateLocale(renderer, template, locale), 'EmailService')
  if (found !== undefined) {
    return found
  }
  throw new NotificationException(
    'TEMPLATE_NOT_FOUND',
    template === CANONICAL_EMAIL_TEMPLATES.OTP_CODE
      ? { template, locale, remedy: OTP_TEMPLATE_REMEDY }
      : { template, locale }
  )
}

/** Renders the template, mapping a renderer failure to `TEMPLATE_RENDER_FAILED`. */
export async function renderTemplate(
  renderer: IEmailTemplateRenderer,
  template: string,
  data: Record<string, unknown>,
  locale: string,
  redactValues?: readonly string[]
): Promise<{ subject: string; html: string; text?: string }> {
  try {
    return await checkedAwait(renderer.render(template, data, locale), 'EmailService')
  } catch (error) {
    // A renderer error can echo the template data (which carries the
    // caller's secrets); declared values are scrubbed from the cause.
    throw new NotificationException(
      'TEMPLATE_RENDER_FAILED',
      { template },
      {
        cause: redactValues ? scrubValuesFromErrorChain(error, redactValues) : error
      }
    )
  }
}
