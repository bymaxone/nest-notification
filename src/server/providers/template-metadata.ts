/**
 * @fileoverview What a template says about itself: reading `meta` and describing a template.
 * @layer infrastructure
 *
 * Kept apart from the renderer so rendering stays one concern. Nothing here runs on the render path.
 */

import type {
  TemplateDescriptor,
  TemplateMeta,
  TemplateVariable
} from '../interfaces/email-template-renderer.interface'
import { copyByName } from '../utils/bounded-list'
import { nullProto } from '../utils/read-options'

/** Matches `{{ path }}` placeholders; the path may contain dots for nested access. */
export const TEMPLATE_VAR_PATTERN = /\{\{\s*([\w.]+)\s*\}\}/g

/** Separates the template name from the locale in a registry key. */
export const KEY_SEPARATOR = '::'

/** The fields of a registered template that {@link describeTemplate} reads. */
export interface DescribedTemplate {
  subject: string
  html: string
  text?: string
  meta?: TemplateMeta
}

/**
 * Copies a `meta` the host supplied, each field read once by name so a key planted on the realm
 * root is not taken for the host's, and a variable is copied the same way.
 *
 * @param meta - The value a host gave as `meta`.
 * @returns The copy, or the value itself when it is not an object (the validation refuses it).
 */
export function copyMeta(meta: unknown): unknown {
  if (typeof meta !== 'object' || meta === null) {
    return meta
  }
  const copy = copyByName(meta, ['name', 'whenSent', 'variables'])
  if (Array.isArray(copy['variables'])) {
    // `Array.from` reads a hole as `undefined`, which the validation then refuses; `map` would keep the hole.
    copy['variables'] = Array.from(copy['variables'] as unknown[], (variable) =>
      typeof variable === 'object' && variable !== null
        ? copyByName(variable, ['name', 'sample'])
        : variable
    )
  }
  return copy
}

/**
 * Whether a copied `meta` has the declared shape.
 *
 * @param meta - A value {@link copyMeta} returned.
 * @returns `true` for `undefined` or a well-formed `meta`.
 */
export function isValidMeta(meta: unknown): boolean {
  if (meta === undefined) {
    return true
  }
  if (typeof meta !== 'object' || meta === null) {
    return false
  }
  const shape = meta as Record<string, unknown>
  const { name, whenSent, variables } = shape
  return (
    (name === undefined || typeof name === 'string') &&
    (whenSent === undefined || typeof whenSent === 'string') &&
    (variables === undefined ||
      (Array.isArray(variables) &&
        variables.every((variable: unknown) => {
          const entry = variable as Record<string, unknown> | null
          return (
            typeof entry === 'object' &&
            entry !== null &&
            typeof entry['name'] === 'string' &&
            typeof entry['sample'] === 'string'
          )
        })))
  )
}

/** The placeholder names found in the texts, each once, in the order first met. */
function placeholderNames(texts: readonly (string | undefined)[]): readonly string[] {
  const names = new Set<string>()
  for (const text of texts.filter((candidate) => candidate !== undefined)) {
    for (const match of text.matchAll(TEMPLATE_VAR_PATTERN)) {
      names.add(match[1] as string)
    }
  }
  return [...names]
}

/**
 * Describes one template.
 *
 * @param key - The template name, without the locale.
 * @param locales - Every locale it is registered for.
 * @param first - The template of the first registered locale.
 * @returns The descriptor: declared metadata, with the name and variables derived when absent.
 */
export function describeTemplate(
  key: string,
  locales: readonly string[],
  first: DescribedTemplate
): TemplateDescriptor {
  const meta = first.meta
  const declared = meta?.variables
  const variables: readonly TemplateVariable[] =
    declared !== undefined
      ? declared.map(({ name, sample }) => nullProto({ name, sample }))
      : placeholderNames([first.subject, first.html, first.text]).map((name) =>
          nullProto({ name, sample: '' })
        )
  return nullProto({
    key,
    locales: [...locales],
    name: meta?.name ?? key,
    whenSent: meta?.whenSent ?? null,
    variables,
    subject: first.subject
  })
}
