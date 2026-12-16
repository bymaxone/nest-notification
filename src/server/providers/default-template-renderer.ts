/**
 * @fileoverview Default `{{var}}`-interpolation email template renderer.
 * @layer infrastructure
 *
 * A minimal renderer: `{{var}}` substitution with automatic HTML escaping in the
 * html body only. It is deliberately not a full templating engine (no `{{#if}}`,
 * no `{{#each}}`, no partials) — consumers needing that plug in
 * Handlebars/MJML/React Email via `IEmailTemplateRenderer`.
 *
 * Security: variable values are HTML-escaped only in the html body, never in the
 * subject or text body (those are not HTML contexts, so escaping would surface
 * literal `&amp;`/`&lt;`). This closes a stored-XSS vector for interpolated names.
 */

import { Injectable } from '@nestjs/common'

import type {
  IEmailTemplateRenderer,
  RenderedEmail,
  TemplateDescriptor,
  TemplateMeta
} from '../interfaces/email-template-renderer.interface'
import { copyByName } from '../utils/bounded-list'
import { nullProto, readName, readTyped } from '../utils/read-options'
import {
  copyMeta,
  describeTemplate,
  isValidMeta,
  KEY_SEPARATOR,
  TEMPLATE_VAR_PATTERN
} from './template-metadata'

/** A raw template: subject + html (+ optional text) with `{{var}}` placeholders. */
export interface TemplateDefinition {
  subject: string
  html: string
  text?: string
  /** What the template says about itself, for an admin to read; rendering ignores it. */
  meta?: TemplateMeta
}

/** Behaviour when an interpolated variable is absent from the render data. */
export type MissingVariableMode = 'empty' | 'throw'

/** Construction options for {@link DefaultTemplateRenderer}. */
export interface DefaultTemplateRendererOptions {
  /** Templates keyed by `${templateName}::${locale}`. */
  templates?: Record<string, TemplateDefinition>
  /** Locale chain tried after the requested one. Defaults to `['en']`. */
  fallbackLocales?: readonly string[]
  /** Missing-variable behaviour: `'empty'` (default) renders `''`; `'throw'` errors. */
  onMissingVar?: MissingVariableMode
  /** When `true`, `{{user.name}}` resolves nested data; otherwise it is a flat key. */
  enableNestedPaths?: boolean
}

/** Default locale chain tried after the requested locale. */
const DEFAULT_FALLBACK_LOCALES: readonly string[] = ['en']

/** A template as the renderer keeps it: its three fields read once, in an object with no prototype. */
function copyTemplate(template: unknown): unknown {
  if (typeof template !== 'object' || template === null) {
    return template
  }
  const copy = copyByName(template, ['subject', 'html', 'text', 'meta'])
  if (copy['meta'] !== undefined) {
    copy['meta'] = copyMeta(copy['meta'])
  }
  return copy
}

/** The copy as the type the host declared: what it holds is checked where it is used, not here. */
function claimTemplate(copy: unknown): TemplateDefinition {
  return copy as TemplateDefinition
}

/**
 * Default renderer based on `{{var}}` interpolation with html-only escaping.
 *
 * Supports a configurable locale fallback chain, optional nested-path resolution,
 * a missing-variable policy, and fail-fast validation of registered templates at
 * construction. It does NOT support conditionals (`{{#if}}`), iteration
 * (`{{#each}}`), or partials — plug a richer engine for those.
 *
 * @example
 * ```ts
 * const renderer = new DefaultTemplateRenderer({
 *   templates: { 'otp_code::en': { subject: 'Code', html: '<p>Hi {{user.name}}</p>' } },
 *   fallbackLocales: ['en'],
 *   enableNestedPaths: true
 * })
 * await renderer.render('otp_code', { user: { name: 'Jane' } }, 'pt-BR')
 * ```
 */
@Injectable()
export class DefaultTemplateRenderer implements IEmailTemplateRenderer {
  readonly name = 'default-interpolation'
  private readonly templates: ReadonlyMap<string, TemplateDefinition>
  private readonly fallbackLocales: readonly string[]
  private readonly onMissingVar: MissingVariableMode
  private readonly enableNestedPaths: boolean

  /**
   * @param options - Templates plus locale/missing-variable/nested-path policy.
   * @throws Error When a registered template lacks a string `subject`/`html`, or
   * carries a non-string `text`.
   */
  constructor(options: DefaultTemplateRendererOptions = {}) {
    // Every option and every field of a template is read by name, so a key planted on the realm root
    // (a `templates` of its own, a `text` for every template) is not taken for the host's.
    const templates = readTyped<DefaultTemplateRendererOptions['templates']>(options, 'templates')
    const entries = Object.entries(templates ?? {}).map(
      ([key, template]): readonly [string, TemplateDefinition] => [
        key,
        claimTemplate(copyTemplate(template))
      ]
    )
    for (const [key, template] of entries) {
      this.assertValidTemplate(key, template)
    }
    this.templates = new Map(entries)
    this.fallbackLocales =
      readTyped<readonly string[] | undefined>(options, 'fallbackLocales') ??
      DEFAULT_FALLBACK_LOCALES
    this.onMissingVar =
      readTyped<MissingVariableMode | undefined>(options, 'onMissingVar') ?? 'empty'
    this.enableNestedPaths = readTyped<boolean | undefined>(options, 'enableNestedPaths') ?? false
  }

  /**
   * Whether a template is registered for the exact name + locale.
   *
   * @param templateName - Template name.
   * @param locale - Requested locale.
   * @returns `true` when the `${name}::${locale}` key exists.
   */
  async hasTemplate(templateName: string, locale: string): Promise<boolean> {
    return this.templates.has(this.key(templateName, locale))
  }

  /**
   * Describes every registered template once, whatever the number of locales.
   *
   * @returns One descriptor per template name, in registration order, read from the first locale
   * registered for it.
   */
  async listTemplates(): Promise<readonly TemplateDescriptor[]> {
    const byName = new Map<string, { locales: string[]; first: TemplateDefinition }>()
    for (const [registryKey, template] of this.templates) {
      const cut = registryKey.lastIndexOf(KEY_SEPARATOR)
      const name = cut < 0 ? registryKey : registryKey.slice(0, cut)
      const locale = cut < 0 ? '' : registryKey.slice(cut + KEY_SEPARATOR.length)
      const held = byName.get(name)
      if (held === undefined) {
        byName.set(name, { locales: [locale], first: template })
      } else {
        held.locales.push(locale)
      }
    }
    return [...byName].map(([name, { locales, first }]) => describeTemplate(name, locales, first))
  }

  /**
   * Renders a template, escaping interpolated values in the html body only.
   *
   * @param templateName - Template name.
   * @param data - Variables to interpolate.
   * @param locale - Requested locale; resolved via the fallback chain.
   * @returns The rendered subject + html (+ text when the template has one).
   * @throws Error When no template in the fallback chain matches, or a variable is
   * missing and `onMissingVar` is `'throw'`.
   */
  async render(
    templateName: string,
    data: Record<string, unknown>,
    locale: string
  ): Promise<RenderedEmail> {
    const template = this.resolveTemplate(templateName, locale)
    const resolve = this.buildResolver(data)
    // No prototype: the caller reads `text`, and a template without one must not answer with a key
    // planted on the realm root.
    return nullProto({
      subject: this.interpolate(template.subject, false, resolve),
      html: this.interpolate(template.html, true, resolve),
      ...(template.text !== undefined
        ? { text: this.interpolate(template.text, false, resolve) }
        : {})
    })
  }

  /** Resolves the first registered template along `[locale, ...fallbackLocales]`. */
  private resolveTemplate(templateName: string, locale: string): TemplateDefinition {
    const chain = [locale, ...this.fallbackLocales.filter((candidate) => candidate !== locale)]
    for (const candidate of chain) {
      const template = this.templates.get(this.key(templateName, candidate))
      if (template) {
        return template
      }
    }
    throw new Error(
      `Template not found: ${templateName} (locale=${locale}, tried=${chain.join(',')})`
    )
  }

  /** Replaces every `{{path}}` placeholder, escaping only when `escape` is `true`. */
  private interpolate(source: string, escape: boolean, resolve: (path: string) => unknown): string {
    return source.replace(TEMPLATE_VAR_PATTERN, (_match: string, path: string): string => {
      const value = resolve(path)
      if (value === undefined || value === null) {
        if (this.onMissingVar === 'throw') {
          throw new Error(`Missing template variable: ${path}`)
        }
        return ''
      }
      const stringValue = String(value)
      return escape ? this.escapeHtml(stringValue) : stringValue
    })
  }

  /**
   * Builds a variable resolver for one render call. A key resolves only when the object holds it as
   * an own enumerable property, so neither flat nor nested resolution can reach inherited or
   * prototype keys, and only the property that is named is read.
   */
  private buildResolver(data: Record<string, unknown>): (path: string) => unknown {
    if (!this.enableNestedPaths) {
      return (path: string): unknown => this.ownValue(data, path)
    }
    return (path: string): unknown => this.resolveNested(data, path)
  }

  /** Walks a dotted path through own enumerable keys, stopping at any non-object. */
  private resolveNested(data: Record<string, unknown>, path: string): unknown {
    let current: unknown = data
    for (const key of path.split('.')) {
      if (current === null || typeof current !== 'object') {
        return undefined
      }
      current = this.ownValue(current as Record<string, unknown>, key)
    }
    return current
  }

  /**
   * The value of `key` when `object` holds it as an own enumerable property, otherwise `undefined`.
   * Called through `Object.prototype` so an object without a prototype works too.
   */
  private ownValue(object: Record<string, unknown>, key: string): unknown {
    return Object.prototype.propertyIsEnumerable.call(object, key)
      ? readName(object, key)
      : undefined
  }

  /**
   * Validates a registered template shape, throwing on the offending key. The
   * optional `text` body, when present, must be a string — a non-string `text`
   * would otherwise pass construction and crash at render time inside
   * `String.prototype.replace`.
   */
  private assertValidTemplate(key: string, template: unknown): void {
    const shape = template as Partial<TemplateDefinition> | null
    if (
      shape === null ||
      typeof shape !== 'object' ||
      typeof shape.subject !== 'string' ||
      typeof shape.html !== 'string' ||
      (shape.text !== undefined && typeof shape.text !== 'string') ||
      !isValidMeta(shape.meta)
    ) {
      throw new Error(`Invalid template "${key}" — must have { subject: string, html: string }`)
    }
  }

  /** Builds the `${templateName}::${locale}` registry key. */
  private key(templateName: string, locale: string): string {
    return `${templateName}${KEY_SEPARATOR}${locale}`
  }

  /** Escapes the five HTML-significant characters. */
  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }
}
