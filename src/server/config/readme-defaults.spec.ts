/**
 * @fileoverview Holds the README Configuration table to `resolveOptions` and `validateOptions`:
 * every stated default, every "required" marker and the OTP length range.
 * @layer infrastructure
 */

import { InMemoryInboxStore } from '../inbox/in-memory-inbox.store'
import { NoOpEmailProvider } from '../providers/no-op-email.provider'
import { InMemoryOtpStorage } from '../providers/in-memory-otp.storage'
import { InMemoryPushDeviceStore } from '../push/in-memory-push-device.store'
import { NoOpNotificationLogRepository } from '../providers/no-op-notification-log.repository'
import type { BymaxNotificationModuleOptions } from '../interfaces/notification-module-options.interface'

import { readmeTable, unquote } from './__tests__/readme-tables'
import { OTP_MAX_LENGTH, OTP_MIN_LENGTH } from './default-options'
import { resolveOptions } from './resolved-options'
import { validateOptions } from './validate-options'

// The README's Configuration table is what a consumer reads as the contract. These cases parse
// it and hold every stated default and every "required" marker to the code, so the next drift
// fails here instead of shipping to npm.

/** A minimal valid configuration built from the bundled adapters: every channel, nothing optional. */
function minimalOptions(): BymaxNotificationModuleOptions {
  return {
    email: { provider: new NoOpEmailProvider(), defaultFrom: 'noreply@example.com' },
    otp: { storage: new InMemoryOtpStorage() },
    audit: { repository: new NoOpNotificationLogRepository() },
    inbox: { store: new InMemoryInboxStore() },
    push: {
      provider: {
        name: 'stub',
        isConfigured: () => true,
        send: () => Promise.resolve({ results: [] }),
        fetchReceipts: () => Promise.resolve([])
      },
      devices: { store: new InMemoryPushDeviceStore(), idSecret: 's'.repeat(32) }
    }
  }
}

const rows = readmeTable(['Section', 'Option', 'Default', 'Notes']).map(
  ([section = '', option = '', fallback = '', notes = '']) => ({
    section: unquote(section),
    option: unquote(option),
    fallback: unquote(fallback),
    notes
  })
)

/** Reads the resolved value a README row documents. */
function resolvedValue(section: string, option: string): unknown {
  const resolved = resolveOptions(minimalOptions())
  const sections = new Map<string, object | undefined>([
    ['global', resolved.global],
    ['email', resolved.email],
    ['otp', resolved.otp],
    ['audit', resolved.audit],
    ['inbox', resolved.inbox],
    ['push', resolved.push]
  ])
  return option.split('.').reduce<unknown>(child, sections.get(section))
}

/** The named member of a configuration object, `undefined` when there is none. */
function child(target: unknown, name: string): unknown {
  return typeof target === 'object' && target !== null
    ? Object.entries(target).find(([key]) => key === name)?.[1]
    : undefined
}

/** A copy of `target` without the option at `path`. */
function omit(target: unknown, [head = '', ...rest]: readonly string[]): object {
  const entries = Object.entries(target as object)
  return Object.fromEntries(
    rest.length === 0
      ? entries.filter(([key]) => key !== head)
      : entries.map(([key, value]) => [key, key === head ? omit(value, rest) : value])
  )
}

/** The minimal configuration with one option of one section left out. */
function withoutOption(section: string, option: string): BymaxNotificationModuleOptions {
  return omit(minimalOptions(), [section, ...option.split('.')]) as BymaxNotificationModuleOptions
}

/** Parses a literal default cell: `'text'`, a number, `true`/`false`, `{}` or `[]`. */
function parseLiteral(cell: string): unknown {
  if (/^'.*'$/.test(cell)) {
    return cell.slice(1, -1)
  }
  if (/^-?\d+$/.test(cell)) {
    return Number(cell)
  }
  if (cell === 'true' || cell === 'false') {
    return cell === 'true'
  }
  if (cell === '{}') {
    return {}
  }
  if (cell === '[]') {
    return []
  }
  return undefined
}

const literalRows = rows.filter((row) => parseLiteral(row.fallback) !== undefined)
const requiredRows = rows.filter((row) => row.fallback.startsWith('— (required)'))

describe('README Configuration table', () => {
  // A table that parses to nothing would let every case below pass vacuously.
  it('should list the sections and options a consumer configures', () => {
    expect(rows.length).toBeGreaterThanOrEqual(10)
    expect(literalRows.length).toBeGreaterThanOrEqual(8)
    expect(requiredRows.length).toBeGreaterThanOrEqual(4)
  })

  // The README states these as defaults; the resolver is what a running module applies.
  it.each(literalRows.map((row) => [`${row.section}.${row.option}`, row] as const))(
    'should document the resolved default of %s',
    (_name, row) => {
      expect(resolvedValue(row.section, row.option)).toEqual(parseLiteral(row.fallback))
    }
  )

  // "— (required)" is a claim that omitting the option is refused at startup.
  it.each(requiredRows.map((row) => [`${row.section}.${row.option}`, row] as const))(
    'should refuse a configuration without the required %s',
    (_name, row) => {
      expect(() => validateOptions(withoutOption(row.section, row.option))).toThrow()
    }
  )

  // The Notes cell states the accepted OTP length; it must be the validator's range.
  it('should state the OTP length range the validator enforces', () => {
    const row = rows.find((r) => r.section === 'otp' && r.option === 'defaultLength')

    expect(row?.notes).toContain(`${OTP_MIN_LENGTH}–${OTP_MAX_LENGTH}`)
  })

  // The audit mask default is documented as "identity": the recipient reaches the sink unchanged.
  it('should document an identity maskRecipient default', () => {
    const row = rows.find((r) => r.section === 'audit' && r.option === 'maskRecipient')
    const mask = resolveOptions(minimalOptions()).audit.maskRecipient

    expect(row?.fallback).toBe('identity')
    expect(mask('jane@acme.com')).toBe('jane@acme.com')
  })
})
