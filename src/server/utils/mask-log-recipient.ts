/**
 * @fileoverview The mask the bundled audit-log repository applies to a recipient before it stores it.
 * @layer domain
 */

/** How much of a recipient that is not an address (a device token, a phone number) is kept. */
const KEPT_TAIL = 6

/**
 * Hides a recipient: an address keeps its first character and its domain (`j***@example.com`), and
 * anything else keeps its last six characters. Masking a masked value answers it unchanged, so the
 * mask can be applied again on read.
 *
 * @param recipient - The recipient as the entry carries it.
 * @returns The masked recipient.
 */
export function maskLogRecipient(recipient: string): string {
  const at = recipient.lastIndexOf('@')
  if (at === -1) {
    return [...recipient].slice(-KEPT_TAIL).join('')
  }
  const [first = ''] = [...recipient.slice(0, at)]
  // An asterisk is never kept, so the mask of a masked address is that address.
  return `${first === '*' ? '' : first}***${recipient.slice(at)}`
}
