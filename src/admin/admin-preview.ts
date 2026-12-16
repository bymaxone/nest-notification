/**
 * @fileoverview Builds the document of a template preview.
 * @layer admin
 */

import { PREVIEW_CONTENT_SECURITY_POLICY, PREVIEW_REFERRER_META } from './admin.constants'

/** Escapes the five characters that can end a text node or an attribute value. */
export function escapeMarkup(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const POLICY_META = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CONTENT_SECURITY_POLICY}">`
const GUARDS = `${POLICY_META}${PREVIEW_REFERRER_META}`
const HEAD_OPEN = /<head(?:\s[^>]*)?>/i

/**
 * The complete document of a preview. The policy meta is the first child of `<head>`, then the
 * referrer meta, so nothing a template carries is parsed before the policy applies.
 * @param html - The rendered body; a full document keeps its own markup after the guards.
 * @param subject - The rendered subject, escaped into `<title>`.
 * @param locale - The locale, escaped into `lang`.
 */
export function buildPreviewDocument(html: string, subject: string, locale: string): string {
  const open = HEAD_OPEN.exec(html)
  if (open !== null) {
    const end = open.index + open[0].length
    return `${html.slice(0, end)}${GUARDS}${html.slice(end)}`
  }
  return (
    `<!DOCTYPE html><html lang="${escapeMarkup(locale)}"><head>${GUARDS}` +
    `<meta charset="utf-8"><title>${escapeMarkup(subject)}</title></head><body>${html}</body></html>`
  )
}
