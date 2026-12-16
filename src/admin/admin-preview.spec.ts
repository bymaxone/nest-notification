/**
 * @fileoverview Holds the preview document to its policy: the exact Content-Security-Policy and
 * referrer meta first in `<head>`, a complete document around a fragment, and a subject or locale
 * that cannot end the element or attribute it is written into.
 * @layer admin
 */

import { PREVIEW_CONTENT_SECURITY_POLICY, PREVIEW_REFERRER_META } from './admin.constants'
import { buildPreviewDocument, escapeMarkup } from './admin-preview'

const POLICY =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: https:; ' +
  "style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'\">"

describe('preview policy', () => {
  it('should pin the policy string whole', () => {
    expect(PREVIEW_CONTENT_SECURITY_POLICY).toBe(
      "default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; font-src data:; " +
        "form-action 'none'; base-uri 'none'"
    )
  })

  it('should pin the referrer meta whole', () => {
    expect(PREVIEW_REFERRER_META).toBe('<meta name="referrer" content="no-referrer">')
  })
})

describe('escapeMarkup', () => {
  it('should escape the five characters, ampersand first', () => {
    expect(escapeMarkup(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;')
  })

  it('should leave plain text alone', () => {
    expect(escapeMarkup('Hello, Jane')).toBe('Hello, Jane')
  })
})

describe('buildPreviewDocument', () => {
  it('should wrap a fragment in a complete document with the policy first in head', () => {
    expect(buildPreviewDocument('<p>Hi</p>', 'Hello', 'pt-BR')).toBe(
      `<!DOCTYPE html><html lang="pt-BR"><head>${POLICY}` +
        '<meta name="referrer" content="no-referrer"><meta charset="utf-8">' +
        '<title>Hello</title></head><body><p>Hi</p></body></html>'
    )
  })

  /*
   * Given a template of any shape, a comment, an attribute or a document of its own
   * When the preview document is built
   * Then our head closes before the first byte of the template, and the guards are its first children
   */
  it.each([
    [
      'a comment that names the head',
      '<!-- Put styles in <head> --><html><head></head><body>b</body></html>'
    ],
    ['an attribute that names the head', '<html><body title="<head>">b</body></html>'],
    [
      'an upper-case head with attributes',
      '<html><HEAD lang="x"><title>t</title></HEAD><body>b</body></html>'
    ],
    [
      'a doctype and a head',
      '<!DOCTYPE html><html><head><title>t</title></head><body>b</body></html>'
    ],
    ['a fragment', '<p>b</p>'],
    ['an empty body', '']
  ])('should keep the guards first in our own head for %s', (_name, html) => {
    const document = buildPreviewDocument(html, 'Hello', 'pt-BR')
    const ours =
      `<!DOCTYPE html><html lang="pt-BR"><head>${POLICY}` +
      '<meta name="referrer" content="no-referrer"><meta charset="utf-8">' +
      '<title>Hello</title></head><body>'

    expect(document).toBe(`${ours}${html}</body></html>`)
    expect(document.indexOf('</head>')).toBe(ours.length - '<body>'.length - '</head>'.length)
  })

  it('should leave a template policy, base and head after our head, where they weigh nothing', () => {
    const html =
      '<html><head><meta http-equiv="Content-Security-Policy" content="default-src *">' +
      '<base href="https://evil.example/"></head><body>b</body></html>'
    const document = buildPreviewDocument(html, 's', 'en')
    const closed = document.indexOf('</head>') + '</head>'.length

    expect(document.slice(0, closed)).not.toContain('evil.example')
    expect(document.slice(0, closed)).not.toContain('default-src *')
    expect(document.slice(closed)).toContain(html)
  })

  it('should never place a template byte before the first closing head', () => {
    const document = buildPreviewDocument('</head><head><meta name=x>', 's', 'en')

    expect(document.indexOf('</head><head><meta name=x>')).toBeGreaterThan(
      document.indexOf('</head>')
    )
  })

  it('should keep the pinned policy closed on the base and the form target', () => {
    expect(PREVIEW_CONTENT_SECURITY_POLICY).toContain("base-uri 'none'")
    expect(PREVIEW_CONTENT_SECURITY_POLICY).toContain("form-action 'none'")
    expect(PREVIEW_CONTENT_SECURITY_POLICY).toContain("default-src 'none'")
  })

  it.each([
    ['</title><script>alert(1)</script>', '</title>'],
    ['"><img src=x onerror=alert(1)>', '<img'],
    ['</script><script>alert(1)</script>', '<script']
  ])('should keep the subject %p inside the title', (subject, token) => {
    const document = buildPreviewDocument('<p>b</p>', subject, 'en')

    expect(document.split('<title>')[1]?.split('</title>')[0]).toBe(escapeMarkup(subject))
    expect(document.replace(`<title>${escapeMarkup(subject)}</title>`, '')).not.toContain(token)
  })

  it('should keep a locale from leaving its attribute', () => {
    const document = buildPreviewDocument('<p>b</p>', 's', '"><script>x</script>')

    expect(document).toContain('lang="&quot;&gt;&lt;script&gt;x&lt;/script&gt;"')
    expect(document).not.toContain('<script>')
  })
})
