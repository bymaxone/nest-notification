/**
 * @fileoverview Pins `SEND_KEYS` and `TEMPLATE_KEYS` by exact value. A mutation run does not
 * change a member of an `as const` list, so only an assertion on the whole value keeps each
 * entry in place.
 * @layer server
 */

import { SEND_KEYS, TEMPLATE_KEYS } from './email-send-keys'

describe('email send key lists', () => {
  // Every field of a raw send, in order: a dropped key is silently never read.
  it('should list exactly the send fields', () => {
    expect(SEND_KEYS).toStrictEqual([
      'tenantId',
      'to',
      'subject',
      'html',
      'text',
      'from',
      'fromName',
      'replyTo',
      'cc',
      'bcc',
      'tags',
      'attachments',
      'userId',
      'auditPurpose',
      'auditRedactValues',
      'publishProviderText',
      'preference',
      'auditMetadata'
    ])
  })

  it('should list exactly the template-send fields', () => {
    expect(TEMPLATE_KEYS).toStrictEqual([
      'tenantId',
      'to',
      'template',
      'data',
      'locale',
      'from',
      'fromName',
      'replyTo',
      'tags',
      'userId',
      'auditRedactValues',
      'publishProviderText',
      'preference',
      'auditMetadata',
      'subjectPrefix',
      'beforeDispatch'
    ])
  })
})
