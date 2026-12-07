/**
 * @fileoverview Nest's own execution context, laid out as each transport lays out its arguments.
 * @layer test
 */
import type { ExecutionContext } from '@nestjs/common'
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host'

/** A context of the given type over the given handler arguments. */
export function contextOfType(type: string, args: unknown[]): ExecutionContext {
  const context: ExecutionContextHost & ExecutionContext = new ExecutionContextHost(args)
  context.setType(type)
  return context
}

/** A microservice context: the message data first. */
export function rpcContext(...args: unknown[]): ExecutionContext {
  return contextOfType('rpc', args)
}

/** An HTTP context: the request, which holds the parsed body, then the response and `next`. */
export function httpContext(body: unknown, request: unknown = { headers: {} }): ExecutionContext {
  return contextOfType('http', [{ ...Object(request), body }, {}, (): void => undefined])
}
