/**
 * @fileoverview Binds a list cursor to the query that issued it.
 * @layer admin
 */

import { createHash } from 'node:crypto'

import { invalidField } from './admin-validation'
import type { CheckedDeliveryQuery } from './admin-validation'

/** The part of a query a cursor is only good for. */
export interface CursorScope {
  /** The tenant, or `null` for the platform. */
  readonly tenantId: string | null
  /** Whose entries the list reads; a cursor of one source is no cursor of the other. */
  readonly source: 'tenants' | 'platform'
  readonly query: Omit<CheckedDeliveryQuery, 'cursor'>
}

/** A short digest of the scope: tenant or platform, filters, window and page size, in order. */
function fingerprint(scope: CursorScope): string {
  const { channel, result, template, from, to, limit } = scope.query
  const parts = [
    scope.tenantId,
    scope.source,
    channel ?? null,
    result ?? null,
    template ?? null,
    from,
    to,
    limit
  ]
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
}

/**
 * Wraps the reader's cursor with the scope that asked for it.
 * @returns An opaque string to hand the caller.
 */
export function issueCursor(scope: CursorScope, readerCursor: string): string {
  return Buffer.from(JSON.stringify({ f: fingerprint(scope), c: readerCursor })).toString(
    'base64url'
  )
}

/**
 * Opens a cursor the caller sent back.
 * The scope is checked and the position is not: the library holds no secret to sign it with, so
 * an edited position is handed to the reader as it is and moves within this scope only.
 * @returns The reader's own cursor.
 * @throws NotificationException `INVALID_QUERY` (field `cursor`) for a cursor that is not
 *   shaped like one this service issued, or that was issued for another tenant, platform or query.
 */
export function openCursor(scope: CursorScope, cursor: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    throw invalidField('cursor')
  }
  const shape = parsed as { f?: unknown; c?: unknown } | null
  if (shape === null || shape.f !== fingerprint(scope) || typeof shape.c !== 'string') {
    throw invalidField('cursor')
  }
  return shape.c
}
