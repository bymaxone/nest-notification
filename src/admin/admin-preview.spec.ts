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

  it.each(['<head>', '<HEAD>', '<head lang="x">'])(
    'should put the guards straight after the %s of a full document',
    (head) => {
      const html = `<html>${head}<title>t</title></head><body>b</body></html>`

      expect(buildPreviewDocument(html, 's', 'en')).toBe(
        `<html>${head}${POLICY}<meta name="referrer" content="no-referrer"><title>t</title></head><body>b</body></html>`
      )
    }
  )

  it('should not mistake a header element for the head', () => {
    const document = buildPreviewDocument('<header>x</header>', 's', 'en')

    expect(document.startsWith('<!DOCTYPE html>')).toBe(true)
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
