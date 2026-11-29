/**
 * @fileoverview The values the `IOtpStorage` contract writes into the storage under test. A consumer
 * runs the contract against a real store, so what it leaves there has to stay recognizable.
 * @layer testing
 */

import type { IOtpStorage, OtpEntry } from '../server/interfaces/otp-storage.interface'
import { InMemoryOtpStorage } from '../server/providers/in-memory-otp.storage'

import { FAST_EXPIRY } from './__tests__/contract-helpers'
import { otpStorageContract } from './otp-storage-contract'

interface Written {
  tenants: Set<string>
  recipients: Set<string>
  purposes: Set<string>
  codes: Set<string>
  compared: Set<string>
}

/** The reference storage, noting every scope it is called with and every value stored in it. */
function recording(written: Written): IOtpStorage {
  const inner = new InMemoryOtpStorage()
  return new Proxy(inner, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property)
      if (typeof value !== 'function') {
        return value
      }
      return (...args: unknown[]): unknown => {
        const [tenant, recipient, purpose, entry] = args
        if (typeof purpose === 'string') {
          written.tenants.add(String(tenant))
          written.recipients.add(String(recipient))
          written.purposes.add(purpose)
        }
        if (property === 'set') {
          written.codes.add((entry as OtpEntry).code)
        }
        if (property === 'deleteIfCode') {
          written.compared.add(String(entry))
        }
        return Reflect.apply(value, target, args) as unknown
      }
    }
  })
}

/** `value` with the run id of this run of the contract replaced by `<run>`. */
function withoutRun(value: string): string {
  return value
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<run>')
    .replace(/_[0-9a-f]{12}_/g, '_<id>_')
}

describe('what otpStorageContract writes into the storage under test', () => {
  const written: Written = {
    tenants: new Set(),
    recipients: new Set(),
    purposes: new Set(),
    codes: new Set(),
    compared: new Set()
  }
  const seen = (values: Set<string>): string[] => [...new Set([...values].map(withoutRun))].sort()

  beforeAll(async () => {
    const storage = recording(written)
    for (const contractCase of otpStorageContract(() => storage, FAST_EXPIRY)) {
      await contractCase.run()
    }
  })

  it('should write under tenants carrying the contract prefix', () => {
    expect(seen(written.tenants)).toStrictEqual([
      'nest_notification_contract_<run>_tenant_a',
      'nest_notification_contract_<run>_tenant_b',
      'nest_notification_contract_<run>_x',
      'nest_notification_contract_<run>_x::y',
      'nest_notification_contract_<run>_x:y'
    ])
  })

  it('should write for recipients of the contract', () => {
    expect(seen(written.recipients)).toStrictEqual([
      '<run>_absent@example.com',
      '<run>_contract@example.com',
      'y::z',
      'y:z',
      'z'
    ])
  })

  it('should write under purposes carrying the contract prefix', () => {
    expect(seen(written.purposes)).toStrictEqual([
      'nest_notification_contract_<id>_purpose_main',
      'nest_notification_contract_<id>_purpose_other'
    ])
  })

  it('should store only its fixed values', () => {
    expect(seen(written.codes)).toStrictEqual(['111111', '222222', 'stored-value-1'])
  })

  it('should compare against its two fixed stored values and no other', () => {
    expect(seen(written.compared)).toStrictEqual(['stored-value-1', 'stored-value-2'])
  })
})
