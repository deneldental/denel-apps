// Property-style tests for specialist commission math. Integration of the
// full posting flow is covered by reconciliation against the GL.

import { Money } from '@denel/utils'
import { describe, expect, it, vi } from 'vitest'
import { computeAccrualsForInvoice } from '../../src/lib/commission-service'

describe('commission math', () => {
  it('commission is computed on line_after_discount, not gross unit price (spec §11.8)', () => {
    const unitPrice = Money.fromString('1500.00')
    const discount = Money.fromString('150.00')
    const afterDiscount = unitPrice.sub(discount)
    const rate = 50
    const commission = afterDiscount.percent(rate)
    expect(commission.toString()).toBe('675.00')
  })

  it('proportional transition — patient pays 40% moves 40% to payable', () => {
    const invoiceTotal = Money.fromString('1500.00')
    const commission = Money.fromString('500.00')
    const paid = Money.fromString('600.00')
    const ratio = paid.toNumber() / invoiceTotal.toNumber()
    const newPayable = commission.mul(ratio)
    expect(newPayable.toString()).toBe('200.00')
  })

  it('full payment moves the entire commission to payable', () => {
    const invoiceTotal = Money.fromString('1000.00')
    const commission = Money.fromString('400.00')
    const ratio = invoiceTotal.toNumber() / invoiceTotal.toNumber()
    expect(commission.mul(ratio).toString()).toBe('400.00')
  })

  it('zero payment keeps the commission accrued (payable = 0)', () => {
    const _invoiceTotal = Money.fromString('1000.00')
    const commission = Money.fromString('400.00')
    const ratio = 0
    expect(commission.mul(ratio).toString()).toBe('0.00')
  })

  it('payout gross/wht/net math', () => {
    const gross = Money.fromString('5000.00')
    const wht = gross.percent(7.5) // standard professional services rate
    const net = gross.sub(wht)
    expect(wht.toString()).toBe('375.00')
    expect(net.toString()).toBe('4625.00')
  })

  it('lifecycle invariant: accrued + payable + paid - reversed == total commission_amount', () => {
    // Simulate a sequence of state transitions on a single commission.
    const commission = Money.fromString('500.00')

    // Initial: fully accrued
    let accrued = commission
    let payable = Money.zero()
    let paid = Money.zero()
    expect(accrued.add(payable).add(paid).eq(commission)).toBe(true)

    // Patient pays 40%: 200 moves accrued → payable
    const delta = commission.mul(0.4)
    accrued = accrued.sub(delta)
    payable = payable.add(delta)
    expect(accrued.add(payable).add(paid).eq(commission)).toBe(true)

    // Payout: payable moves to paid
    paid = paid.add(payable)
    payable = Money.zero()
    expect(accrued.add(payable).add(paid).eq(commission)).toBe(true)

    // Patient pays the rest: 300 from accrued → payable, then paid via a later payout
    accrued = Money.zero()
    payable = commission.mul(0.6)
    expect(accrued.add(payable).add(paid).eq(commission)).toBe(true)
  })
})

// ── Who earns commission (walk problems P1-17 / P1-29) ──────────────────────
//
// The clinic pays every doctor a percentage of the services they perform. The
// engine has never looked at whether a specialist is internal or external, and
// these pin that: each case runs once per type and must give the same numbers.
// A line earns at its own rate when it has one, else at the specialist's
// default; a rate of 0 (or none) earns nothing.

type FakeLine = {
  id: string
  invoiceId: string
  specialistId: string | null
  commissionRate: number | null
  /** The part of the line the rate applies to (0241); absent or null = the whole line. */
  commissionBase?: number | null
  lineAfterDiscount: number
}

/** The two reads `computeAccrualsForInvoice` makes, and nothing else. */
function fakeDb(lines: FakeLine[], specialist: Record<string, unknown>) {
  return {
    query: {
      invoiceLines: { findMany: vi.fn().mockResolvedValue(lines) },
      specialists: { findMany: vi.fn().mockResolvedValue([specialist]) },
    },
  } as unknown as Parameters<typeof computeAccrualsForInvoice>[0]
}

const lineOf = (over: Partial<FakeLine> = {}): FakeLine => ({
  id: 'line-1',
  invoiceId: 'inv-1',
  specialistId: 'sp-1',
  commissionRate: null,
  // GHS 500.00 after discount, in pesewas.
  lineAfterDiscount: 50_000,
  ...over,
})

describe.each(['internal', 'external'])('computeAccrualsForInvoice — an %s specialist', (type) => {
  const specialistOf = (defaultCommissionRate: number) => ({
    id: 'sp-1',
    name: 'Mathias Elorm',
    specialistType: type,
    defaultCommissionRate,
  })

  it('default 40 on a line gives 40% of lineAfterDiscount', async () => {
    const db = fakeDb([lineOf()], specialistOf(40))
    expect(await computeAccrualsForInvoice(db, 'inv-1')).toEqual([
      {
        invoiceLineId: 'line-1',
        specialistId: 'sp-1',
        grossAmount: 50_000,
        commissionRate: 40,
        commissionAmount: 20_000,
      },
    ])
  })

  it('a line rate beats the default', async () => {
    const db = fakeDb([lineOf({ commissionRate: 25 })], specialistOf(40))
    expect(await computeAccrualsForInvoice(db, 'inv-1')).toEqual([
      {
        invoiceLineId: 'line-1',
        specialistId: 'sp-1',
        grossAmount: 50_000,
        commissionRate: 25,
        commissionAmount: 12_500,
      },
    ])
  })

  it('a line rate of 0 gives no accrual', async () => {
    const db = fakeDb([lineOf({ commissionRate: 0 })], specialistOf(40))
    expect(await computeAccrualsForInvoice(db, 'inv-1')).toEqual([])
  })

  it('default 0 with no line rate gives none', async () => {
    const db = fakeDb([lineOf()], specialistOf(0))
    expect(await computeAccrualsForInvoice(db, 'inv-1')).toEqual([])
  })

  // Batch B2, 3-13: the routes refuse a rate above 100 now, but a line written before that (or by
  // anything else) still carries one. The engine is the last line: a commission is never more than
  // the line it is a percentage of.
  it('a line rate of 150 gives 100% of the line, never more', async () => {
    const db = fakeDb([lineOf({ commissionRate: 150 })], specialistOf(40))
    expect(await computeAccrualsForInvoice(db, 'inv-1')).toEqual([
      {
        invoiceLineId: 'line-1',
        specialistId: 'sp-1',
        grossAmount: 50_000,
        commissionRate: 100,
        commissionAmount: 50_000,
      },
    ])
  })

  it('a default of 250 is held to 100% too', async () => {
    const db = fakeDb([lineOf()], specialistOf(250))
    const [accrual] = await computeAccrualsForInvoice(db, 'inv-1')
    expect(accrual.commissionRate).toBe(100)
    expect(accrual.commissionAmount).toBe(50_000)
  })

  it('a rate of exactly 100 is 100%, and a negative or unreadable rate earns nothing', async () => {
    const full = fakeDb([lineOf({ commissionRate: 100 })], specialistOf(40))
    expect((await computeAccrualsForInvoice(full, 'inv-1'))[0].commissionAmount).toBe(50_000)

    for (const bad of [-5, Number.NaN]) {
      const db = fakeDb([lineOf({ commissionRate: bad })], specialistOf(40))
      expect(await computeAccrualsForInvoice(db, 'inv-1'), String(bad)).toEqual([])
    }
  })
})

// ── A lab line pays on the margin (Task 8.3, P2-46) ─────────────────────────
//
// A lab line is charged GHS 900 for work the lab costs GHS 400. When the clinic turns "Lab work pays
// doctor commission" on, the doctor earns on the margin (GHS 500), not on the whole charge. A rate
// cannot say that exactly (40 × 500 / 900 = 22.22…% does not fit the integer `commission_rate`), so the
// line carries `commissionBase`, the amount the rate applies to, in pesewas. NULL = the whole line,
// which is every line there is today.

describe('computeAccrualsForInvoice — a line with a commission base', () => {
  const specialistOf = (defaultCommissionRate: number) => ({
    id: 'sp-1',
    name: 'Mathias Elorm',
    specialistType: 'internal',
    defaultCommissionRate,
  })

  it('base 50_000 on a 90_000 line at 40% accrues 20_000 with gross 50_000', async () => {
    const db = fakeDb(
      [lineOf({ lineAfterDiscount: 90_000, commissionBase: 50_000 })],
      specialistOf(40)
    )

    expect(await computeAccrualsForInvoice(db, 'inv-1')).toEqual([
      {
        invoiceLineId: 'line-1',
        specialistId: 'sp-1',
        grossAmount: 50_000,
        commissionRate: 40,
        commissionAmount: 20_000,
      },
    ])
  })

  it('a base above the line is held to the line', async () => {
    const db = fakeDb(
      [lineOf({ lineAfterDiscount: 50_000, commissionBase: 70_000 })],
      specialistOf(40)
    )

    expect(await computeAccrualsForInvoice(db, 'inv-1')).toEqual([
      {
        invoiceLineId: 'line-1',
        specialistId: 'sp-1',
        grossAmount: 50_000,
        commissionRate: 40,
        commissionAmount: 20_000,
      },
    ])
  })

  it('base 0 earns nothing', async () => {
    const db = fakeDb([lineOf({ lineAfterDiscount: 90_000, commissionBase: 0 })], specialistOf(40))

    expect(await computeAccrualsForInvoice(db, 'inv-1')).toEqual([])
  })

  it('a negative base earns nothing, never a negative commission', async () => {
    const db = fakeDb(
      [lineOf({ lineAfterDiscount: 90_000, commissionBase: -100 })],
      specialistOf(40)
    )

    expect(await computeAccrualsForInvoice(db, 'inv-1')).toEqual([])
  })

  it('a null base is unchanged', async () => {
    const db = fakeDb(
      [lineOf({ lineAfterDiscount: 90_000, commissionBase: null })],
      specialistOf(40)
    )

    expect(await computeAccrualsForInvoice(db, 'inv-1')).toEqual([
      {
        invoiceLineId: 'line-1',
        specialistId: 'sp-1',
        grossAmount: 90_000,
        commissionRate: 40,
        commissionAmount: 36_000,
      },
    ])
  })

  it('the base takes the line’s own rate when it has one, and the rate is still capped at 100', async () => {
    const own = fakeDb(
      [lineOf({ lineAfterDiscount: 90_000, commissionBase: 50_000, commissionRate: 25 })],
      specialistOf(40)
    )
    expect((await computeAccrualsForInvoice(own, 'inv-1'))[0]).toMatchObject({
      grossAmount: 50_000,
      commissionRate: 25,
      commissionAmount: 12_500,
    })

    const over = fakeDb(
      [lineOf({ lineAfterDiscount: 90_000, commissionBase: 50_000, commissionRate: 150 })],
      specialistOf(40)
    )
    expect((await computeAccrualsForInvoice(over, 'inv-1'))[0]).toMatchObject({
      grossAmount: 50_000,
      commissionRate: 100,
      commissionAmount: 50_000,
    })
  })
})
