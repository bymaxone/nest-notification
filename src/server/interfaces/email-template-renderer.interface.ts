/**
 * @fileoverview Email template renderer contract (`IEmailTemplateRenderer`).
 * @layer domain
 *
 * Pluggable templating: the default is `{{var}}` interpolation with HTML escape;
 * consumers may plug in Handlebars / MJML / React Email by implementing this.
 */

/** A rendered email — subject + bodies ready to hand to an `IEmailProvider`. */
export interface RenderedEmail {
  subject: string
  html: string
  text?: string
}

/** A variable a template reads, with an example value for a preview. */
export interface TemplateVariable {
  name: string
  sample: string
}

/** What a template says about itself, for an admin to read. None of it affects rendering. */
export interface TemplateMeta {
  /** Display name. */
  name?: string
  /** One sentence on when the template is sent. */
  whenSent?: string
  /** The variables the template reads, each with a sample value. */
  variables?: readonly TemplateVariable[]
}

/** One template as {@link IEmailTemplateRenderer.listTemplates} describes it. */
export interface TemplateDescriptor {
  /** Template name, without the locale. */
  key: string
  /** Every locale the template is registered for. */
  locales: readonly string[]
  /** `meta.name`, else the key. */
  name: string
  /** `meta.whenSent`, or `null` when the template gave none. */
  whenSent: string | null
  /** The declared variables, else the placeholder names found in the template, with `sample: ''`. */
  variables: readonly TemplateVariable[]
  /** The raw subject of the first registered locale, placeholders intact. */
  subject: string
}

/**
 * Email template renderer.
 *
 * Lets the email channel swap engines (simple interpolation, Handlebars, MJML,
 * React Email, …) behind one contract.
 */
export interface IEmailTemplateRenderer {
  /**
   * Renders a template to a subject + HTML (and optionally text) body.
   *
   * @param templateName - Template key (e.g. `'otp_code'`, `'welcome'`).
   * @param data - Variables to interpolate.
   * @param locale - Locale (e.g. `'en'`, `'pt-BR'`).
   * @returns The rendered email.
   * @throws Error When the template is not found.
   */
  render(
    templateName: string,
    data: Record<string, unknown>,
    locale: string
  ): Promise<RenderedEmail>

  /**
   * Whether the renderer has the template registered for the locale — lets
   * `EmailService` fail early when a template is missing.
   */
  hasTemplate(templateName: string, locale: string): Promise<boolean>

  /**
   * Describes every registered template, one entry per template name. Optional: a renderer that
   * cannot say what it holds leaves it out, and a caller treats that as "not supported".
   *
   * @returns The descriptors, in registration order.
   */
  listTemplates?(): Promise<readonly TemplateDescriptor[]>

  /** Renderer name (e.g. `'default-interpolation'`, `'handlebars'`). */
  readonly name: string
}
