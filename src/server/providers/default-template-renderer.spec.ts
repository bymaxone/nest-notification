/**
 * @fileoverview Pins `DefaultTemplateRenderer`: `{{var}}` interpolation with html-only escaping,
 * missing-variable handling, nested paths, locale fallback chains and the not-found error,
 * `hasTemplate`, and construction-time rejection of malformed templates.
 * @layer infrastructure
 */

/**
 * @fileoverview Pins `DefaultTemplateRenderer`: `{{var}}` interpolation with html-only escaping,
 * missing-variable handling, nested paths, locale fallback chains and the not-found error,
 * `hasTemplate`, and construction-time rejection of malformed templates.
 * @layer infrastructure
 */

import { DefaultTemplateRenderer } from './default-template-renderer'

const templates = {
  'otp_code::en': {
    subject: 'Code for {{name}}',
    html: '<p>Hi {{name}}, your code is {{code}}</p>',
    text: 'Hi {{name}}, your code is {{code}}'
  },
  'welcome::en': { subject: 'Welcome', html: '<p>Welcome</p>' }
}

describe('DefaultTemplateRenderer', () => {
  // Identity contract: the renderer names itself for audit/logging.
  it('should report name "default-interpolation"', () => {
    expect(new DefaultTemplateRenderer().name).toBe('default-interpolation')
  })

  // Plain interpolation: variables are substituted in subject, html, and text.
  it('should interpolate variables into subject, html, and text', async () => {
    const renderer = new DefaultTemplateRenderer({ templates })

    const rendered = await renderer.render('otp_code', { name: 'Jane', code: '123456' }, 'en')

    expect(rendered.subject).toBe('Code for Jane')
    expect(rendered.html).toBe('<p>Hi Jane, your code is 123456</p>')
    expect(rendered.text).toBe('Hi Jane, your code is 123456')
  })

  // XSS gate: a value containing markup must be escaped in the html body only —
  // the subject and text bodies are not HTML contexts and stay raw.
  it('should escape interpolated values in the html body only', async () => {
    const renderer = new DefaultTemplateRenderer({ templates })

    const rendered = await renderer.render('otp_code', { name: '<script>', code: '1&2"3\'' }, 'en')

    expect(rendered.html).toContain('Hi &lt;script&gt;,')
    expect(rendered.html).toContain('1&amp;2&quot;3&#39;')
    expect(rendered.subject).toBe('Code for <script>')
    expect(rendered.text).toContain('1&2"3\'')
  })

  // A placeholder with surrounding whitespace inside the braces is still matched
  // and interpolated — pins the trailing `\s*` in the var pattern (a `\S*` mutant
  // would fail to consume the space before `}}` and leave the placeholder literal).
  it('should interpolate a placeholder that has whitespace inside the braces', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'x::en': { subject: 'Hi {{ name }}', html: '<p>{{  name  }}</p>' } }
    })

    const rendered = await renderer.render('x', { name: 'Jane' }, 'en')

    expect(rendered.subject).toBe('Hi Jane')
    expect(rendered.html).toBe('<p>Jane</p>')
  })

  // A dotted path stops at the first non-object, and a STRING is the case that proves it stops
  // rather than merely misses. Without the type guard, `Object.entries('Jane')` yields index
  // keys, so `{{ name.0 }}` renders the letter 'J' — a template author walking a path that does
  // not exist gets a plausible-looking character instead of nothing, and the same slip against
  // `{{ token.0 }}` would leak the first character of a secret into an email.
  it('should render nothing for a path that walks into a string', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'x::en': { subject: 'Hi {{ name.0 }}', html: '<p>{{ name.length }}</p>' } }
    })

    const rendered = await renderer.render('x', { name: 'Jane' }, 'en')

    expect(rendered.subject).toBe('Hi ')
    expect(rendered.html).toBe('<p></p>')
  })

  // A placeholder whose variable is absent from the data renders as an empty
  // string rather than literal "undefined" (default onMissingVar: 'empty').
  it('should render a missing variable as an empty string by default', async () => {
    const renderer = new DefaultTemplateRenderer({ templates })

    const rendered = await renderer.render('otp_code', {}, 'en')

    expect(rendered.subject).toBe('Code for ')
    expect(rendered.html).toBe('<p>Hi , your code is </p>')
  })

  // A null value is treated as missing and renders as an empty string.
  it('should treat a null value as missing', async () => {
    const renderer = new DefaultTemplateRenderer({ templates })

    const rendered = await renderer.render('otp_code', { name: null, code: '1' }, 'en')

    expect(rendered.subject).toBe('Code for ')
  })

  // onMissingVar 'throw' surfaces the offending variable name (fail fast).
  it('should throw with the variable name when onMissingVar is "throw"', async () => {
    const renderer = new DefaultTemplateRenderer({ templates, onMissingVar: 'throw' })

    await expect(renderer.render('otp_code', { name: 'Jane' }, 'en')).rejects.toThrow(
      'Missing template variable: code'
    )
  })

  // A template without a text body must omit `text` from the rendered output.
  it('should omit text when the template has none', async () => {
    const renderer = new DefaultTemplateRenderer({ templates })

    const rendered = await renderer.render('welcome', {}, 'en')

    expect(rendered.subject).toBe('Welcome')
    expect(rendered.text).toBeUndefined()
  })

  // Fallback chain: tries [locale, ...fallbackLocales] in order, first match wins.
  it('should resolve along the fallback chain in order', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: {
        'otp_code::pt': { subject: 'Código', html: '<p>pt</p>' },
        'otp_code::en': { subject: 'Code', html: '<p>en</p>' }
      },
      fallbackLocales: ['pt', 'en']
    })

    const rendered = await renderer.render('otp_code', {}, 'pt-BR')

    expect(rendered.subject).toBe('Código')
  })

  // Fallback chain skips the requested locale when it also appears in the list
  // (no duplicate lookups) and lands on the next available template.
  it('should fall through to a later fallback locale without duplicating', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'welcome::en': { subject: 'Welcome', html: '<p>en</p>' } },
      fallbackLocales: ['en']
    })

    const rendered = await renderer.render('welcome', {}, 'en')

    expect(rendered.subject).toBe('Welcome')
  })

  // With no explicit fallbackLocales the default chain (`['en']`) is used, so a
  // non-en locale still resolves an en-only template — pins both the default-array
  // value and its `'en'` string literal (an empty array / empty string would fail to
  // reach the en template and throw instead).
  it('should fall back to the default en chain when none is configured', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'welcome::en': { subject: 'Welcome', html: '<p>en</p>' } }
    })

    const rendered = await renderer.render('welcome', {}, 'fr')

    expect(rendered.subject).toBe('Welcome')
  })

  // A truly missing template throws with the name, locale, and tried chain.
  it('should throw with the template name and tried chain when not found', async () => {
    const renderer = new DefaultTemplateRenderer({ templates, fallbackLocales: ['en'] })

    await expect(renderer.render('missing', {}, 'fr')).rejects.toThrow(
      'Template not found: missing (locale=fr, tried=fr,en)'
    )
  })

  // When the requested locale also appears in fallbackLocales, the chain must not
  // duplicate it — pins the `.filter(candidate => candidate !== locale)` dedup: a
  // mutant dropping the filter (or forcing its predicate true) would report
  // `tried=en,en` instead of `tried=en`.
  it('should not duplicate the requested locale in the tried chain', async () => {
    const renderer = new DefaultTemplateRenderer({ templates, fallbackLocales: ['en'] })

    await expect(renderer.render('missing', {}, 'en')).rejects.toThrow(
      'Template not found: missing (locale=en, tried=en)'
    )
  })

  // hasTemplate reflects registry membership for the exact name + locale.
  it('should report hasTemplate correctly', async () => {
    const renderer = new DefaultTemplateRenderer({ templates })

    await expect(renderer.hasTemplate('otp_code', 'en')).resolves.toBe(true)
    await expect(renderer.hasTemplate('otp_code', 'fr')).resolves.toBe(false)
  })

  // Nested paths: when enabled, {{user.name}} traverses the data object.
  it('should resolve nested paths when enableNestedPaths is true', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'greet::en': { subject: 'Hi {{user.name}}', html: '<p>{{user.name}}</p>' } },
      enableNestedPaths: true
    })

    const rendered = await renderer.render('greet', { user: { name: 'Maria' } }, 'en')

    expect(rendered.subject).toBe('Hi Maria')
    expect(rendered.html).toBe('<p>Maria</p>')
  })

  // Nested paths off (default): a dotted placeholder is treated as a flat key,
  // which is absent from the data and therefore renders empty.
  it('should treat a dotted placeholder as a flat key by default', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'greet::en': { subject: 'Hi {{user.name}}', html: '<p>x</p>' } }
    })

    const rendered = await renderer.render('greet', { user: { name: 'Maria' } }, 'en')

    expect(rendered.subject).toBe('Hi ')
  })

  // Nested path that traverses a null intermediate yields empty, never an error.
  it('should return empty when a nested path traverses null', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'greet::en': { subject: 'Hi {{user.name}}', html: '<p>x</p>' } },
      enableNestedPaths: true
    })

    const rendered = await renderer.render('greet', { user: null }, 'en')

    expect(rendered.subject).toBe('Hi ')
  })

  // Nested path whose intermediate key is absent (undefined) also yields empty.
  it('should return empty when a nested path traverses an absent key', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'greet::en': { subject: 'Hi {{a.b.c}}', html: '<p>x</p>' } },
      enableNestedPaths: true
    })

    const rendered = await renderer.render('greet', { a: {} }, 'en')

    expect(rendered.subject).toBe('Hi ')
  })

  // Nested path that descends into a non-object (primitive) yields empty.
  it('should return empty when a nested path descends into a primitive', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'greet::en': { subject: 'Hi {{a.b}}', html: '<p>x</p>' } },
      enableNestedPaths: true
    })

    const rendered = await renderer.render('greet', { a: 'str' }, 'en')

    expect(rendered.subject).toBe('Hi ')
  })

  // A path whose final segment is a valid string INDEX must still resolve empty —
  // pins the `typeof current !== 'object'` guard: a mutant dropping it would index
  // the string ('Bob'[0] === 'B') and leak a character instead of stopping.
  it('should not index into a string when a nested path descends into one', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'greet::en': { subject: 'Hi {{a.0}}', html: '<p>x</p>' } },
      enableNestedPaths: true
    })

    const rendered = await renderer.render('greet', { a: 'Bob' }, 'en')

    expect(rendered.subject).toBe('Hi ')
  })

  // Construction validation: a null template value fails fast.
  it('should reject a null template at construction', () => {
    expect(() => new DefaultTemplateRenderer({ templates: { 'x::en': null as never } })).toThrow(
      'Invalid template "x::en" — must have { subject: string, html: string }'
    )
  })

  // Construction validation: a non-object template value fails fast.
  it('should reject a non-object template at construction', () => {
    expect(() => new DefaultTemplateRenderer({ templates: { 'x::en': 'nope' as never } })).toThrow(
      'Invalid template "x::en"'
    )
  })

  // Construction validation: a callable (function) carrying string subject/html is
  // still rejected — pins the `typeof shape !== 'object'` guard specifically, which a
  // mutant dropping it would let through (its subject/html strings pass every other
  // check), constructing a renderer that crashes at render time on a non-plain shape.
  it('should reject a function template even with string subject and html', () => {
    const fnTemplate = Object.assign(() => undefined, { subject: 'S', html: '<p>x</p>' })

    expect(
      () => new DefaultTemplateRenderer({ templates: { 'x::en': fnTemplate as never } })
    ).toThrow('Invalid template "x::en"')
  })

  // Construction validation: a template missing `subject` fails fast.
  it('should reject a template without a string subject at construction', () => {
    expect(
      () => new DefaultTemplateRenderer({ templates: { 'x::en': { html: '<p>x</p>' } as never } })
    ).toThrow('Invalid template "x::en"')
  })

  // Construction validation: a template missing `html` fails fast.
  it('should reject a template without a string html at construction', () => {
    expect(
      () => new DefaultTemplateRenderer({ templates: { 'x::en': { subject: 'S' } as never } })
    ).toThrow('Invalid template "x::en"')
  })

  // Construction validation: a present-but-non-string `text` fails fast instead
  // of crashing at render time inside `String.prototype.replace`.
  it('should reject a template whose text is not a string at construction', () => {
    expect(
      () =>
        new DefaultTemplateRenderer({
          templates: { 'x::en': { subject: 'S', html: '<p>x</p>', text: 123 } as never }
        })
    ).toThrow('Invalid template "x::en"')
  })

  // Construction validation: a valid string `text` is accepted and renders.
  it('should accept a template with a valid string text at construction', async () => {
    const renderer = new DefaultTemplateRenderer({
      templates: { 'x::en': { subject: 'S', html: '<p>{{n}}</p>', text: 'Hi {{n}}' } }
    })

    const rendered = await renderer.render('x', { n: 'Jane' }, 'en')

    expect(rendered.text).toBe('Hi Jane')
  })
})
