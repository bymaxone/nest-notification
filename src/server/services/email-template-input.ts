/**
 * @fileoverview Builds the send input a template send hands to the send itself.
 * @layer application
 */

import { NotificationException } from '../errors/notification-exception'
import { nullProto, readTyped } from '../utils/read-options'
import type { EmailSendInput, EmailSendTemplateInput, EmailTag } from './email-inputs'

/**
 * The subject of a template send. With no prefix it is what the renderer answered, untouched, as
 * it was before a prefix existed. With a prefix it is the prefix and the subject, which needs the
 * subject to be text: joining one that is not would turn `undefined` into the word.
 *
 * @throws NotificationException `TEMPLATE_RENDER_FAILED` for a prefix and a subject that is not text.
 */
function prefixedSubject(input: EmailSendTemplateInput, subject: unknown): string {
  if (input.subjectPrefix === undefined) {
    return subject as string
  }
  if (typeof subject !== 'string') {
    throw new NotificationException('TEMPLATE_RENDER_FAILED', { template: input.template })
  }
  return `${input.subjectPrefix}${subject}`
}

/**
 * The send input a template send hands to the send itself. Each optional field is carried only when
 * the caller gave it, so an absent field never becomes an `{ x: undefined }` key that the send would
 * read as an explicit value rather than a missing one.
 *
 * @param input - What the caller asked for.
 * @param rendered - The rendered subject and body.
 * @param tags - The tags of the message, the template's among them.
 * @returns The input of the send.
 */
export function templateSendInput(
  input: EmailSendTemplateInput,
  rendered: { subject: string; html: string; text?: string | undefined },
  tags: EmailTag[]
): EmailSendInput {
  // The renderer's answer is the host's object: its fields are read by name, so one it leaves out is
  // absent and not a key planted on the realm root.
  const text = readTyped<string | undefined>(rendered, 'text')
  // No prototype: the send reads `text`, `cc`, `bcc`, `attachments` and the rest by name off this
  // object, and a field that is not set must be absent, not a key planted on the realm root.
  return nullProto({
    tenantId: input.tenantId,
    to: input.to,
    subject: prefixedSubject(input, readTyped<unknown>(rendered, 'subject')),
    html: readTyped<string>(rendered, 'html'),
    tags,
    auditPurpose: input.template,
    ...(text !== undefined ? { text } : {}),
    ...(input.from !== undefined ? { from: input.from } : {}),
    ...(input.fromName !== undefined ? { fromName: input.fromName } : {}),
    ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
    ...(input.userId !== undefined ? { userId: input.userId } : {}),
    ...(input.auditMetadata !== undefined ? { auditMetadata: input.auditMetadata } : {}),
    ...(input.auditRedactValues !== undefined
      ? { auditRedactValues: input.auditRedactValues }
      : {}),
    ...(input.publishProviderText !== undefined
      ? { publishProviderText: input.publishProviderText }
      : {})
  })
}
