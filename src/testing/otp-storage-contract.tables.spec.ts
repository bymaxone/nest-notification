/**
 * @fileoverview Pins `CASE_BUILDERS` by exact value. A mutation run does not change a member of an
 * `as const` table, so only an assertion on the whole value keeps each entry in place.
 * @layer testing
 */

import { CASE_BUILDERS } from './otp-storage-contract'

describe('contract case table', () => {
  // Every obligation the contract executes, in the order it reports them; the builders are named
  // by function.
  it('should list exactly the case builders in order', () => {
    expect(CASE_BUILDERS.map((build) => build.name)).toStrictEqual([
      'roundTripCase',
      'absentCase',
      'tenantScopeCase',
      'recipientScopeCase',
      'purposeScopeCase',
      'deleteCase',
      'ttlCase',
      'updateKeepsTtlCase',
      'updateAfterExpiryCase',
      'consumeNotFoundCase',
      'consumeSpendsCase',
      'consumeCeilingCase',
      'consumeAtomicCase',
      'cooldownHoldsCase',
      'cooldownZeroCase',
      'cooldownTenantScopeCase',
      'cooldownRecipientScopeCase',
      'cooldownPurposeScopeCase',
      'cooldownAtomicCase',
      'keyBoundaryCase',
      'cooldownKeyBoundaryCase',
      'failureCountCase',
      'failureScopeCase',
      'failureBoundaryCase',
      'failureClearCase',
      'failureTtlCase',
      'failureAtomicCase',
      'deleteIfCodeCase',
      'deleteIfCodeAtomicCase'
    ])
  })
})
