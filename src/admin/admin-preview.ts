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

/**
 * The complete document of a preview. The document is always this function's own: the policy meta
 * is the first child of its `<head>`, then the referrer meta, and its `</head>` closes before the
 * first byte of the template. The template is placed in the body and is never searched, so nothing
 * it carries (a comment, an attribute or a head of its own) can move the guards. A browser reads a
 * `<head>` start tag in a body as nothing and merges the attributes of `<html>` and `<body>` onto
 * ours, so what the template's own head held renders in the body and its `<title>` does not replace
 * ours.
 * @param html - The rendered template, taken whole.
 * @param subject - The rendered subject, escaped into `<title>`.
 * @param locale - The locale, escaped into `lang`.
 */
export function buildPreviewDocument(html: string, subject: string, locale: string): string {
  return (
    `<!DOCTYPE html><html lang="${escapeMarkup(locale)}"><head>${GUARDS}` +
    `<meta charset="utf-8"><title>${escapeMarkup(subject)}</title></head><body>${html}</body></html>`
  )
}
