/**
 * @fileoverview What the audit interceptor reads per transport, and what it copies from it.
 * @layer infrastructure
 */
import type { ExecutionContext } from '@nestjs/common'
import { firstValueFrom, of, throwError } from 'rxjs'

import type { ResolvedNotificationOptions } from '../config/resolved-options'
import type { NotificationLogEntry } from '../interfaces/notification-log-repository.interface'

import { contextOfType, httpContext, rpcContext } from './__tests__/execution-context'
import { NotificationAuditInterceptor } from './notification-audit.interceptor'

const dispatch = {
  channel: 'otp',
  tenantId: 'payload_tenant',
  payload: { recipient: 'maria@x.com', purpose: 'email_verification' }
}

const email = (payload: object): object => ({ channel: 'email', tenantId: 't', payload })

/** Runs one call through the interceptor and returns what it asked and wrote. */
async function intercept(context: ExecutionContext, failure?: Error) {
  const entries: NotificationLogEntry[] = []
  const resolver = jest.fn((): string => 'resolved_tenant')
  const options: ResolvedNotificationOptions = {
    global: { redisNamespace: 'notification', defaultLocale: 'en', tenantIdResolver: resolver },
    audit: { swallowErrors: false, maskRecipient: (recipient: string): string => recipient }
  }
  const interceptor = new NotificationAuditInterceptor(options, {
    name: 'capture',
    create: async (entry: NotificationLogEntry): Promise<void> => {
      entries.push(entry)
    }
  })
  const handle = () => (failure ? throwError(() => failure) : of('done'))
  await firstValueFrom(interceptor.intercept(context, { handle })).catch((error: unknown) => {
    if (error !== failure) {
      throw error
    }
  })
  return { resolver, entries }
}

describe('NotificationAuditInterceptor over HTTP', () => {
  it('records the dispatch in the body and hands the resolver the request', async () => {
    const context = httpContext(dispatch)

    const seen = await intercept(context)

    expect(seen.resolver).toHaveBeenCalledWith(context.switchToHttp().getRequest())
    expect(seen.entries.map((entry) => entry.tenantId)).toEqual(['resolved_tenant'])
  })

  // The body is the dispatch: a request object that merely carries the fields is not one.
  it.each([
    ['a request with no body', undefined, { ...dispatch }],
    ['a body that is not a dispatch', { hello: 'world' }, { headers: {} }]
  ])('records nothing for %s', async (_label, body, request) => {
    const seen = await intercept(httpContext(body, request))

    expect(seen.entries).toEqual([])
    expect(seen.resolver).not.toHaveBeenCalled()
  })

  it('does not scan the other handler arguments', async () => {
    const seen = await intercept(contextOfType('http', [{ headers: {} }, { ...dispatch }]))

    expect(seen.entries).toEqual([])
  })
})

// The body reaches the interceptor before any pipe, so its values are the caller's.
describe('NotificationAuditInterceptor and an unvalidated payload', () => {
  it.each([
    ['an object', { evil: true }, ''],
    ['an array holding an object', [{ evil: true }], ''],
    ['a number', 42, '']
  ])('records no recipient for %s', async (_label, to, recipient) => {
    const seen = await intercept(httpContext(email({ to, template: 'welcome' })))

    expect(seen.entries.map((entry) => entry.recipient)).toEqual([recipient])
  })

  it('records no recipient for an OTP recipient that is not text', async () => {
    const payload = { recipient: { evil: true }, purpose: 'login' }

    const seen = await intercept(rpcContext({ channel: 'otp', tenantId: 't', payload }))

    expect(seen.entries.map((entry) => entry.recipient)).toEqual([''])
  })

  it('leaves out a template that is not text', async () => {
    const seen = await intercept(httpContext(email({ to: 'a@x.com', template: { evil: true } })))

    expect(seen.entries).toHaveLength(1)
    expect(seen.entries[0]).not.toHaveProperty('purpose')
  })

  // A code that is not text can be repeated in a rendering nothing here can predict, so the whole
  // message goes. A padded one is repeated bare by a handler behind a trimming pipe.
  it.each([
    ['a submitted code', '482913', 'code [code] is wrong, [code]'],
    ['a padded code', ' 482913\n', 'code [code] is wrong, [code]'],
    ['a numeric code', 482913, '[message withheld]'],
    ['a code in an array', ['482913'], '[message withheld]'],
    ['a code in an object', { value: '482913' }, '[message withheld]'],
    ['nothing for an empty code', '', 'code 482913 is wrong, 482913'],
    ['nothing for a blank code', '  ', 'code 482913 is wrong, 482913'],
    ['nothing for a null code', null, 'code 482913 is wrong, 482913']
  ])('keeps %s out of the error message', async (_label, code, message) => {
    const input = { ...dispatch, payload: { ...dispatch.payload, code } }

    const seen = await intercept(httpContext(input), new Error('code 482913 is wrong, 482913'))

    expect(seen.entries.map((entry) => entry.errorMessage)).toEqual([message])
  })

  it('adds no error message to a successful call that submitted a numeric code', async () => {
    const input = { ...dispatch, payload: { ...dispatch.payload, code: 482913 } }

    const seen = await intercept(httpContext(input))

    expect(seen.entries).toHaveLength(1)
    expect(seen.entries[0]).not.toHaveProperty('errorMessage')
  })
})
