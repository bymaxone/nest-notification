/**
 * @fileoverview The opaque cursor of `list`: the last id of a page, tied to its tenant and user.
 * @layer utils
 *
 * The digest makes a cursor of another pair fail instead of paging from an unrelated place. It is
 * not a signature: the pair always comes from the caller, so a forged cursor pages only the
 * caller's own inbox.
 */

import { sha256Hex } from '../utils/captured-crypto'
import { hashTenantRecipient } from '../utils/hash'

/** Hex characters of the digest a cursor starts with. */
const DIGEST_LENGTH = 32

/** Longer than any cursor the library issues. */
const MAX_CURSOR_LENGTH = 512

const BASE64URL = /^[A-Za-z0-9_-]+$/

function digestOf(tenantId: string, userId: string, id: string): string {
  return sha256Hex(`${hashTenantRecipient(tenantId, userId)}:${id}`).slice(0, DIGEST_LENGTH)
}

/**
 * @param tenantId - The pair's tenant.
 * @param userId - The pair's user.
 * @param id - The last item of the page.
 * @returns The cursor of the next page.
 */
export function cursorOf(tenantId: string, userId: string, id: string): string {
  return Buffer.from(`${digestOf(tenantId, userId, id)}${id}`, 'utf8').toString('base64url')
}

/**
 * @param tenantId - The caller's tenant.
 * @param userId - The caller's user.
 * @param cursor - What the caller sent.
 * @returns The id the next page starts below, or `undefined` for anything this pair was not issued.
 */
export function idOfCursor(tenantId: string, userId: string, cursor: unknown): string | undefined {
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH || !BASE64URL.test(cursor)) {
    return undefined
  }
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8')
  const id = decoded.slice(DIGEST_LENGTH)
  const isIssued = id !== '' && decoded.slice(0, DIGEST_LENGTH) === digestOf(tenantId, userId, id)
  return isIssued ? id : undefined
}
