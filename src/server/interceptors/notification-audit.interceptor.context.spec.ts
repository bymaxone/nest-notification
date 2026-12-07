/**
 * @fileoverview What the audit interceptor sees per transport, over Nest's own execution context.
 * @layer infrastructure
 */
import type { ExecutionContext } from '@nestjs/common'
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host'
import { firstValueFrom, of } from 'rxjs'

import type { ResolvedNotificationOptions } from '../config/resolved-options'
import type { NotificationLogEntry } from '../interfaces/notification-log-repository.interface'
import type { DispatchInput } from '../services/notification.service'

import { NotificationAuditInterceptor } from './notification-audit.interceptor'

const dispatch: DispatchInput = {
  channel: 'otp',
  tenantId: 'payload_tenant',
  payload: { recipient: 'maria@x.com', purpose: 'email_verification' }
}

/** Runs one successful call through the interceptor and returns what it asked and wrote. */
async function intercept(type: 'http' | 'rpc' | 'ws', args: unknown[]) {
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
  const context: ExecutionContextHost & ExecutionContext = new ExecutionContextHost(args)
  context.setType(type)
  await firstValueFrom(interceptor.intercept(context, { handle: () => of('done') }))
  return { resolver, tenants: entries.map((entry) => entry.tenantId) }
}

describe('NotificationAuditInterceptor over a Nest execution context', () => {
  // An HTTP context holds the request, the response and `next`: a dispatch in the body is not seen.
  it('does not see a dispatch in the body of an HTTP request', async () => {
    const request = { headers: {}, body: dispatch }

    const seen = await intercept('http', [request, {}, () => undefined])

    expect(seen.tenants).toEqual([])
    expect(seen.resolver).not.toHaveBeenCalled()
  })

  // The scan looks at the request object itself, so one that carries the dispatch fields is recorded.
  it('records an HTTP call whose request object has the dispatch shape', async () => {
    const request = { headers: {}, ...dispatch }

    const seen = await intercept('http', [request, {}, () => undefined])

    expect(seen.resolver).toHaveBeenCalledWith(request)
    expect(seen.tenants).toEqual(['resolved_tenant'])
  })

  // A microservice context holds the message data first, so the resolver is handed the data.
  it('hands the resolver the message data of a microservice handler', async () => {
    const seen = await intercept('rpc', [dispatch, {}])

    expect(seen.resolver).toHaveBeenCalledWith(dispatch)
    expect(seen.tenants).toEqual(['resolved_tenant'])
  })

  // A gateway context holds the client socket first, so the resolver is handed the socket.
  it('hands the resolver the client socket of a gateway handler', async () => {
    const client = { id: 'socket-1' }

    const seen = await intercept('ws', [client, dispatch])

    expect(seen.resolver).toHaveBeenCalledWith(client)
    expect(seen.tenants).toEqual(['resolved_tenant'])
  })

  // With no first argument there is nothing to hand the resolver, so the payload tenant stands.
  it('records the payload tenant when the first context argument is absent', async () => {
    const seen = await intercept('rpc', [undefined, dispatch])

    expect(seen.resolver).not.toHaveBeenCalled()
    expect(seen.tenants).toEqual(['payload_tenant'])
  })
})
