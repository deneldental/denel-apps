/**
 * Task 8.22-D fix round (I-2) — the invoice-status predicates live beside the status words, not in a component.
 *
 * `isClosedInvoiceStatus` was written in `features/activity/components/shared.tsx` (a component module of the
 * activity feature) and the finance page imported it from there. It now lives in `shared/utils/invoice-status.ts`
 * beside `invoice-status-label.ts`, and the activity module re-exports it, so the reception lens and anything
 * else that imports it from there keeps working.
 */
import { describe, expect, it } from 'vitest'
import { isClosedInvoiceStatus as closedFromActivity } from '@/features/activity/components/shared'
import { isClosedInvoiceStatus, isDraftInvoiceStatus } from '@/shared/utils/invoice-status'

describe('isClosedInvoiceStatus (an invoice nobody collects on any more)', () => {
  it('is true for a void invoice and a written-off one', () => {
    expect(isClosedInvoiceStatus('void')).toBe(true)
    expect(isClosedInvoiceStatus('written_off')).toBe(true)
  })

  it('is false for every status that is still live or settled: draft, issued, part-paid, paid', () => {
    for (const status of ['draft', 'issued', 'partially_paid', 'paid', 'overdue', 'waived'])
      expect(isClosedInvoiceStatus(status), status).toBe(false)
  })

  it('is false for no status at all', () => {
    expect(isClosedInvoiceStatus(null)).toBe(false)
    expect(isClosedInvoiceStatus(undefined)).toBe(false)
    expect(isClosedInvoiceStatus('')).toBe(false)
  })
})

describe('isDraftInvoiceStatus (an unconfirmed estimate: nothing is posted, nobody owes it yet)', () => {
  it('is true for a draft only', () => {
    expect(isDraftInvoiceStatus('draft')).toBe(true)
    for (const status of ['issued', 'partially_paid', 'paid', 'void', 'written_off'])
      expect(isDraftInvoiceStatus(status), status).toBe(false)
  })

  it('is false for no status at all', () => {
    expect(isDraftInvoiceStatus(null)).toBe(false)
    expect(isDraftInvoiceStatus(undefined)).toBe(false)
  })
})

describe('the activity module’s old export', () => {
  it('is the same function, so nothing that imported it from there breaks', () => {
    expect(closedFromActivity).toBe(isClosedInvoiceStatus)
  })
})
