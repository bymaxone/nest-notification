/**
 * @fileoverview Which tenant an intercepted call is filed under, per transport.
 * @layer infrastructure
 */
import type { ExecutionContext } from '@nestjs/common'
import { firstValueFrom, of } from 'rxjs'

import type { ResolvedNotificationOptions } from '../config/resolved-options'
import type { NotificationLogEntry } from '../interfaces/notification-log-repository.interface'
import type { NotificationRequest } from '../interfaces/notification-module-options.interface'

import { contextOfType, httpContext, rpcContext } from './__tests__/execution-context'
import { NotificationAuditInterceptor } from './notification-audit.interceptor'

const dispatchFor = (tenantId: string) => ({
  channel: 'otp',
  tenantId,
  payload: { recipient: 'maria@x.com', purpose: 'email_verification' }
})

const transports: [string, (dispatch: unknown) => ExecutionContext][] = [
  ['http', (dispatch) => httpContext(dispatch)],
  ['rpc', (dispatch) => rpcContext(dispatch, {})],
  ['ws', (dispatch) => contextOfType('ws', [{ id: 'socket-1' }, dispatch])],
  ['graphql', (dispatch) => contextOfType('graphql', [undefined, dispatch, {}, {}])]
]

async function entryFor(
  context: ExecutionContext,
  tenantIdResolver?: (request: NotificationRequest) => string
): Promise<NotificationLogEntry> {
  const entries: NotificationLogEntry[] = []
  const options: ResolvedNotificationOptions = {
    global: {
      redisNamespace: 'notification',
      defaultLocale: 'en',
      ...(tenantIdResolver === undefined ? {} : { tenantIdResolver })
    },
    audit: { swallowErrors: false, maskRecipient: (recipient: string): string => recipient }
  }
  const interceptor = new NotificationAuditInterceptor(options, {
    name: 'capture',
    create: async (entry: NotificationLogEntry): Promise<void> => {
      entries.push(entry)
    }
  })
  await firstValueFrom(interceptor.intercept(context, { handle: () => of('done') }))
  const [entry] = entries
  if (entry === undefined) {
    throw new Error('no entry was written')
  }
  return entry
}

describe.each(transports)('tenant of an intercepted %s call', (type, contextOf) => {
  it('never files the entry under the tenant the caller named, without a resolver', async () => {
    const entry = await entryFor(contextOf(dispatchFor('victim')))

    expect(entry.tenantId).toBe('')
    expect(entry.metadata).toEqual({
      interceptedBy: 'NotificationAuditInterceptor',
      claimedTenantId: 'victim'
    })
  })

  it('never files the entry under the tenant the caller named, with a resolver', async () => {
    const entry = await entryFor(contextOf(dispatchFor('victim')), () => 'acme')

    // Only an HTTP call has a request to hand the resolver.
    expect(entry.tenantId).toBe(type === 'http' ? 'acme' : '')
    expect(entry.metadata?.['claimedTenantId']).toBe(type === 'http' ? undefined : 'victim')
  })
})

describe('the claimed tenant id', () => {
  const claimOf = async (tenantId: string): Promise<unknown> =>
    (await entryFor(httpContext(dispatchFor(tenantId)))).metadata?.['claimedTenantId']

  it('is carried up to 128 characters', async () => {
    expect(await claimOf('t'.repeat(128))).toBe('t'.repeat(128))
  })

  it.each([
    ['longer than 128 characters', 't'.repeat(129)],
    ['empty', ''],
    ['blank', '   '],
    ['carrying a control character', 'acme\nforged'],
    ['not well-formed UTF-16', 'acme\ud800']
  ])('is left out when it is %s, and the entry is still written', async (_label, tenantId) => {
    expect(await claimOf(tenantId)).toBeUndefined()
  })
})
