/**
 * Task 8.4 (P2-13) — what saving an X-ray tells the person who saved it about the money.
 *
 * `POST /api/xrays` answers with the charge it made (or why it made none) and the screens used to drop
 * it, so an X-ray with no price was saved and charged nothing in silence. `xrayChargeMessage` turns that
 * answer into one sentence and a tone. It is pure: the amounts are pesewas and go through
 * `formatCurrency`.
 */
import { describe, expect, it } from 'vitest'
import type { XrayCharge } from '@/features/xrays/types'
import { chargeRefreshKeys, xrayChargeMessage } from '@/features/xrays/utils/charge-message'
import { queryKeys } from '@/lib/query-keys'

const chosen = { typeChosen: true }

describe('xrayChargeMessage', () => {
  it('a charged invoice names the amount and the invoice', () => {
    const charge: XrayCharge = {
      charged: true,
      kind: 'invoice',
      invoiceId: 'inv-1',
      invoiceNumber: 'INV-2026-00007',
      amount: 4000,
    }

    const m = xrayChargeMessage(charge, chosen)

    expect(m.tone).toBe('success')
    expect(m.text).toContain('Charged GH₵40.00')
    expect(m.text).toContain('INV-2026-00007')
  })

  it('still says what was charged when the answer names no invoice number', () => {
    const m = xrayChargeMessage(
      { charged: true, kind: 'invoice', invoiceId: 'inv-1', amount: 4000 },
      chosen
    )

    expect(m.tone).toBe('success')
    expect(m.text).toContain('Charged GH₵40.00')
    expect(m.text).not.toMatch(/undefined|null/)
  })

  it('a counter receipt (an X-ray from another clinic) says there is no invoice', () => {
    const m = xrayChargeMessage(
      { charged: true, kind: 'direct', journalPosted: true, amount: 12000 },
      chosen
    )

    expect(m.tone).toBe('success')
    expect(m.text).toContain('Charged GH₵120.00')
    expect(m.text).toMatch(/no invoice/i)
  })

  it('says the amount was not reported, rather than showing zero, when a charge came without one', () => {
    const m = xrayChargeMessage({ charged: true, kind: 'invoice', invoiceId: 'inv-1' }, chosen)

    expect(m.tone).toBe('success')
    expect(m.text).not.toContain('GH₵0.00')
    expect(m.text).toMatch(/amount was not reported/i)
  })

  it('no_price with a type says an administrator must price it', () => {
    const m = xrayChargeMessage({ charged: false, kind: 'skipped', reason: 'no_price' }, chosen)

    expect(m.tone).toBe('warning')
    expect(m.text).toMatch(/^Nothing was charged/)
    expect(m.text).toMatch(/administrator must price it/i)
  })

  it('no_price without a type says to choose a type', () => {
    const m = xrayChargeMessage(
      { charged: false, kind: 'skipped', reason: 'no_price' },
      { typeChosen: false }
    )

    expect(m.tone).toBe('warning')
    expect(m.text).toMatch(/^Nothing was charged/)
    expect(m.text).toMatch(/choose the type/i)
    expect(m.text).not.toMatch(/administrator/i)
  })

  it('closed_period warns', () => {
    const m = xrayChargeMessage(
      { charged: false, kind: 'skipped', amount: 4000, reason: 'closed_period' },
      chosen
    )

    expect(m.tone).toBe('warning')
    expect(m.text).toMatch(/^Nothing was charged/)
    expect(m.text).toMatch(/period is closed/i)
  })

  it('null warns', () => {
    const m = xrayChargeMessage(null, chosen)

    expect(m.tone).toBe('warning')
    expect(m.text).toMatch(/could not be charged|could not be made/i)
  })

  it.each([
    ['zero_amount', /price for this X-ray is zero/i],
    ['no_revenue_account', /income account/i],
    ['skipped', /switched off/i],
  ] as const)('%s warns and says why', (reason, why) => {
    const m = xrayChargeMessage({ charged: false, kind: 'skipped', reason }, chosen)

    expect(m.tone).toBe('warning')
    expect(m.text).toMatch(/^Nothing was charged/)
    expect(m.text).toMatch(why)
  })

  it('a charge that was not made and gives no reason still says nothing was charged', () => {
    const m = xrayChargeMessage({ charged: false, kind: 'skipped' }, chosen)

    expect(m.tone).toBe('warning')
    expect(m.text).toMatch(/^Nothing was charged/)
  })
})

// Fix round 1: a charged save raised an invoice on the patient's account.
describe('chargeRefreshKeys', () => {
  it("is the patient's ledger and the invoice lists when a charge was made", () => {
    const invoice: XrayCharge = { charged: true, kind: 'invoice', invoiceId: 'inv-1', amount: 4000 }

    expect(chargeRefreshKeys(invoice, 'pat-1')).toEqual([
      queryKeys.patients.balance('pat-1'),
      queryKeys.invoices.all,
    ])
  })

  it('is nothing when no charge was made, the charge failed, or the answer had none', () => {
    expect(
      chargeRefreshKeys({ charged: false, kind: 'skipped', reason: 'no_price' }, 'pat-1')
    ).toEqual([])
    expect(chargeRefreshKeys(null, 'pat-1')).toEqual([])
    expect(chargeRefreshKeys(undefined, 'pat-1')).toEqual([])
  })

  it('names the patient it was asked about', () => {
    const invoice: XrayCharge = { charged: true, kind: 'invoice', invoiceId: 'inv-1', amount: 4000 }

    expect(chargeRefreshKeys(invoice, 'pat-2')[0]).toEqual(queryKeys.patients.balance('pat-2'))
    expect(chargeRefreshKeys(invoice, 'pat-2')[0]).not.toEqual(queryKeys.patients.balance('pat-1'))
  })
})
