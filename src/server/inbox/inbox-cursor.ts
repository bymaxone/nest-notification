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

/** Printable ASCII, where code unit order and byte order are one order in every store. */
const ITEM_ID = /^[\x20-\x7e]+$/

/** The longest cursor issued: an id at its bound, one byte a character, in base64url. */
const MAX_CURSOR_LENGTH = Math.ceil(((DIGEST_LENGTH + MAX_ITEM_ID_LENGTH) * 4) / 3)

/** Whether a value can name an item: 1 to 128 printable ASCII characters. */
export function isItemId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_ITEM_ID_LENGTH && ITEM_ID.test(value)
}

/**
 * @param id - The id of an item about to be stored.
 * @throws TypeError When it cannot name an item. The id is not quoted.
 */
export function assertItemId(id: unknown): void {
  if (!isItemId(id)) {
    throw new TypeError('An inbox item id is 1 to 128 printable ASCII characters')
  }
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
