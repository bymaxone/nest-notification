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

/** The most characters an item id may have. */
const MAX_ITEM_ID_LENGTH = 128

/** The longest cursor issued: an id at its bound, three bytes a character, in base64url. */
const MAX_CURSOR_LENGTH = Math.ceil(((DIGEST_LENGTH + MAX_ITEM_ID_LENGTH * 3) * 4) / 3)

/** Whether a value can name an item: text of 1 to 128 characters. */
export function isItemId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= MAX_ITEM_ID_LENGTH
}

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
 * Reads a cursor back. Only the exact text `cursorOf` issued for this pair is accepted.
 *
 * @param tenantId - The tenant asking.
 * @param userId - The user asking.
 * @param cursor - What the caller sent.
 * @returns The id the cursor names, or `undefined` when it was not issued to this pair.
 */
export function idOfCursor(tenantId: string, userId: string, cursor: unknown): string | undefined {
  // Bounded before it is decoded: the caller chooses its length.
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) {
    return undefined
  }
  const id = Buffer.from(cursor, 'base64url').toString('utf8').slice(DIGEST_LENGTH)
  // Compared as text: a decoder drops unused bits, so several texts hold the same bytes.
  return isItemId(id) && cursor === cursorOf(tenantId, userId, id) ? id : undefined
}
