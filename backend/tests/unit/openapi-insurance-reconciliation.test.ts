/**
 * Task 8.18, fix round 1 — the API document says who may record what the insurer paid.
 *
 * `PATCH /api/insurance/reconciliation/{id}` answers 403 in two new ways: `MODULE_SWITCHED_OFF` (Insurance
 * is switched off in Module Visibility and the caller is not an Administrator; Task 8.11 / M-11) and
 * `ADMINISTRATOR_ONLY` (a body with `insurerPaidAmount` from anyone but an Administrator; Task 8.18,
 * P2-81b). Both were missing from `lib/openapi-spec.ts`, so a caller of the API read a route that answered
 * 200 or nothing. The routes' own tests are `routes/insurance-money-doors-switched-off.test.ts` and
 * `routes/insurance-reconcile-admin-only.test.ts`; this pins the document.
 */
import { describe, expect, it } from 'vitest'
import { openapiSpec } from '../../src/lib/openapi-spec'

type Operation = { description?: string; responses?: Record<string, { description?: string }> }
const paths = (openapiSpec as unknown as { paths: Record<string, Record<string, Operation>> }).paths
const patch = paths['/api/insurance/reconciliation/{id}']?.patch

describe('PATCH /api/insurance/reconciliation/{id} in the API document', () => {
  it('is documented', () => {
    expect(patch).toBeDefined()
  })

  it('documents the 403 with both of its codes', () => {
    const description = patch?.responses?.['403']?.description ?? ''

    expect(description).toContain('MODULE_SWITCHED_OFF')
    expect(description).toContain('ADMINISTRATOR_ONLY')
    // The 200 it already had is still there.
    expect(patch?.responses?.['200']).toBeDefined()
  })

  it('says what makes the call Administrator-only, and that a notes-only call is open', () => {
    const text = patch?.description ?? ''

    expect(text).toContain('insurerPaidAmount')
    expect(text).toMatch(/Administrator-only/)
    expect(text).toMatch(/only `notes`/)
    // `0` and `null` record a payment too (a full write-off), so they are refused like any other figure.
    expect(text).toMatch(/`0` and `null`/)
  })
})
