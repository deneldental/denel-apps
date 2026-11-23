/**
 * admin-v1 X-ray auto-charge smoke tests (§9.6 + §9.7).
 *
 * Proves the X-ray auto-charge posts to the double-entry GL:
 *   - INTERNAL capture → a patient invoice (DR 1200 AR / CR 4100 revenue),
 *     priced from the `xray` Services catalog; an explicit override is honoured;
 *     `skipCharge` / an unpriced type are no-ops (non-blocking).
 *   - EXTERNAL capture → a direct receipt (DR 1000 Cash / CR 4100 revenue).
 *   - §9.7 `getXrayDailySummary` returns the internal/external split + revenue.
 *
 * Run with `doppler run -- pnpm --filter backend test admin-v1-xray-charge`
 * (gated on DATABASE_URL). Every test runs inside `withRollback` (always rolled
 * back; the shared dev DB is never mutated) and asserts the actual journal lines.
 */

import { randomUUID } from 'node:crypto'
import { Money } from '@denel/utils'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import {
  invoiceLines,
  invoices,
  journalEntries,
  services,
  specialistCommissions,
  xrayRecords,
  xrayTypes,
} from '../../src/db/schema'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import {
  autoChargeXray,
  getXrayDailySummary,
  resolveXrayPrice,
} from '../../src/lib/xray-charge-service'
import { accountIdByCode, anyUserId, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** withRollback + an OPEN accounting period covering today (issue/post need one). */
async function withPostingRollback(fn: (tx: DB) => Promise<void>) {
  await withRollback(async (tx) => {
    await getOrCreatePeriodFor(tx, new Date())
    await fn(tx)
  })
}

// ── JE helpers (same shape as the walk-in / money-flow suites) ───────────────

type Line = { accountId: string; debit: number | null; credit: number | null }

async function liveEntry(tx: DB, sourceDocType: string, sourceDocId: string) {
  const e = await tx.query.journalEntries.findFirst({
    where: and(
      eq(journalEntries.sourceDocType, sourceDocType as never),
      eq(journalEntries.sourceDocId, sourceDocId),
      eq(journalEntries.isReversal, false)
    ),
    with: { lines: true },
  })
  if (!e) return null
  return { id: e.id, lines: (e as unknown as { lines: Line[] }).lines }
}

const sumDebit = (lines: Line[]) => lines.reduce((s, l) => s + Number(l.debit ?? 0), 0)
const sumCredit = (lines: Line[]) => lines.reduce((s, l) => s + Number(l.credit ?? 0), 0)
const debitOn = (lines: Line[], id: string) =>
  lines.filter((l) => l.accountId === id).reduce((s, l) => s + Number(l.debit ?? 0), 0)
const creditOn = (lines: Line[], id: string) =>
  lines.filter((l) => l.accountId === id).reduce((s, l) => s + Number(l.credit ?? 0), 0)
const expectBalanced = (lines: Line[]) =>
  expect(Money.from(sumDebit(lines)).eq(Money.from(sumCredit(lines)))).toBe(true)

// ── fixture builders ─────────────────────────────────────────────────────────

async function makeXrayType(tx: DB): Promise<string> {
  const [t] = await tx
    .insert(xrayTypes)
    .values({ name: `it-xt-${randomUUID().slice(0, 10)}`, displayName: 'IT Bitewing' })
    .returning()
  return t.id
}

/**
 * A priced `xray` catalog service pointing at the given xray type.
 * `amount` is CENTS (migration 0209) — 25000 is GHS 250.00.
 */
async function makeXrayService(
  tx: DB,
  opts: {
    userId: string
    xrayTypeId: string
    amount: number
    taxStatus?: string
    /** Set to line two services up by age, or to give them the same age. */
    createdAt?: Date
    /** Set to fix which of two services sorts first by id. */
    id?: string
  }
): Promise<string> {
  const [svc] = await tx
    .insert(services)
    .values({
      ...(opts.id ? { id: opts.id } : {}),
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
      category: 'xray',
      name: `IT X-ray ${randomUUID().slice(0, 6)}`,
      amount: opts.amount,
      xrayTypeId: opts.xrayTypeId,
      taxStatus: opts.taxStatus ?? 'exempt',
      status: 'active',
      createdById: opts.userId,
    })
    .returning()
  return svc.id
}

async function makeXrayRecord(
  tx: DB,
  opts: { patientId: string; xrayTypeId: string; origin: 'internal' | 'external'; userId: string }
) {
  const [r] = await tx
    .insert(xrayRecords)
    .values({
      patientId: opts.patientId,
      xrayTypeId: opts.xrayTypeId,
      origin: opts.origin,
      imageUrl: 'https://example.test/it-xray.png',
      uploadedById: opts.userId,
    })
    .returning()
  return r
}

const n = (v: unknown) => Money.from(v as never).toNumber()

// ── tests ────────────────────────────────────────────────────────────────────

describe.skipIf(noDb)('admin-v1 X-ray auto-charge (§9.6) → GL', () => {
  it('internal capture creates a patient invoice at the catalog price', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx)
      await makeXrayService(tx, { userId, xrayTypeId, amount: 25000 })
      const record = await makeXrayRecord(tx, {
        patientId,
        xrayTypeId,
        origin: 'internal',
        userId,
      })

      const res = await autoChargeXray(tx, { record, userId })

      expect(res.charged).toBe(true)
      expect(res.kind).toBe('invoice')
      expect(res.amount).toBe(25000) // cents; `n()` below reports the cedis view
      const invoiceId = res.invoiceId
      if (!invoiceId) throw new Error('expected an invoice id')

      const inv = await tx.query.invoices.findFirst({ where: eq(invoices.id, invoiceId) })
      expect(inv?.status).toBe('issued')
      expect(n(inv?.total)).toBe(250)
      expect(n(inv?.subtotal)).toBe(250)

      const rev = await accountIdByCode(tx, '4100') // imaging → Diagnostic revenue
      const ar = await accountIdByCode(tx, '1200')
      const je = await liveEntry(tx, 'invoice', invoiceId)
      if (!je) throw new Error('no invoice entry')
      expectBalanced(je.lines)
      expect(debitOn(je.lines, ar)).toBe(25000)
      expect(creditOn(je.lines, rev)).toBe(25000)
    })
  })

  // Task 8.3 (P2-16, owner answer 4): an X-ray earns the doctor nothing. The auto-charge names no doctor
  // on its invoice line, so no commission accrues however the catalogue service is set.
  it('the auto-charge puts no doctor on the line and accrues no commission', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx)
      await makeXrayService(tx, { userId, xrayTypeId, amount: 25000 })
      const record = await makeXrayRecord(tx, { patientId, xrayTypeId, origin: 'internal', userId })

      const res = await autoChargeXray(tx, { record, userId })

      const invoiceId = res.invoiceId
      if (!invoiceId) throw new Error('expected an invoice id')
      const lines = await tx
        .select()
        .from(invoiceLines)
        .where(eq(invoiceLines.invoiceId, invoiceId))
      expect(lines).toHaveLength(1)
      expect(lines[0].specialistId).toBeNull()
      expect(lines[0].commissionRate).toBeNull()
      expect(lines[0].commissionBase).toBeNull()
      const accrued = await tx
        .select()
        .from(specialistCommissions)
        .where(eq(specialistCommissions.invoiceId, invoiceId))
      expect(accrued).toHaveLength(0)
      const commissionExpense = await accountIdByCode(tx, '5110')
      const je = await liveEntry(tx, 'invoice', invoiceId)
      if (!je) throw new Error('no invoice entry')
      expect(debitOn(je.lines, commissionExpense)).toBe(0)
    })
  })

  it('an explicit override is charged instead of the catalog price', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx)
      await makeXrayService(tx, { userId, xrayTypeId, amount: 25000 })
      const record = await makeXrayRecord(tx, {
        patientId,
        xrayTypeId,
        origin: 'internal',
        userId,
      })

      const res = await autoChargeXray(tx, { record, userId, amountOverride: 8000 })

      expect(res.charged).toBe(true)
      expect(res.amount).toBe(8000)
      const invoiceId = res.invoiceId
      if (!invoiceId) throw new Error('expected an invoice id')
      const inv = await tx.query.invoices.findFirst({ where: eq(invoices.id, invoiceId) })
      expect(n(inv?.total)).toBe(80)

      const rev = await accountIdByCode(tx, '4100')
      const je = await liveEntry(tx, 'invoice', invoiceId)
      if (!je) throw new Error('no invoice entry')
      expect(creditOn(je.lines, rev)).toBe(8000)
    })
  })

  it('skipCharge is a no-op (capture is never blocked by billing)', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx)
      await makeXrayService(tx, { userId, xrayTypeId, amount: 25000 })
      const record = await makeXrayRecord(tx, {
        patientId,
        xrayTypeId,
        origin: 'internal',
        userId,
      })

      const res = await autoChargeXray(tx, { record, userId, skipCharge: true })
      expect(res.charged).toBe(false)
      expect(res.kind).toBe('skipped')
      expect(res.reason).toBe('skipped')
    })
  })

  it('an unpriced X-ray type is a no-op (no catalog price → no_price)', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx) // no service pointing at it
      const record = await makeXrayRecord(tx, {
        patientId,
        xrayTypeId,
        origin: 'internal',
        userId,
      })

      const res = await autoChargeXray(tx, { record, userId })
      expect(res.charged).toBe(false)
      expect(res.reason).toBe('no_price')
    })
  })

  // Task 8.4 (P2-13): the price an X-ray is charged comes from the ONE active xray service linked to its
  // type. The Services routes now refuse a second one, but data from before that (or two administrators
  // acting at once) can still hold two, and the price must not depend on which row the database hands
  // back first: the oldest wins, and the id settles a tie.
  it('with two linked services resolveXrayPrice picks the oldest', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const xrayTypeId = await makeXrayType(tx)
      // The newer service is inserted FIRST, so a lookup that took whichever row comes back first
      // would price the X-ray at GH₵300.00.
      await makeXrayService(tx, {
        userId,
        xrayTypeId,
        amount: 30000,
        createdAt: new Date('2026-06-01T10:00:00Z'),
      })
      const oldest = await makeXrayService(tx, {
        userId,
        xrayTypeId,
        amount: 25000,
        createdAt: new Date('2026-01-01T10:00:00Z'),
      })

      const price = await resolveXrayPrice(tx, xrayTypeId)

      expect(price?.serviceId).toBe(oldest)
      expect(price?.amount).toBe(25000)
    })
  })

  it('with two linked services of the same age the lower id is the price', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const xrayTypeId = await makeXrayType(tx)
      const sameMoment = new Date('2026-03-01T10:00:00Z')
      // The higher id goes in first, so only the id (not the order of insertion) can pick the lower one.
      await makeXrayService(tx, {
        userId,
        xrayTypeId,
        amount: 30000,
        createdAt: sameMoment,
        id: 'f0000000-0000-4000-8000-000000000002',
      })
      await makeXrayService(tx, {
        userId,
        xrayTypeId,
        amount: 25000,
        createdAt: sameMoment,
        id: 'f0000000-0000-4000-8000-000000000001',
      })

      const price = await resolveXrayPrice(tx, xrayTypeId)

      expect(price?.serviceId).toBe('f0000000-0000-4000-8000-000000000001')
      expect(price?.amount).toBe(25000)
    })
  })

  it('autoChargeXray returns invoiceNumber', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx)
      await makeXrayService(tx, { userId, xrayTypeId, amount: 25000 })
      const record = await makeXrayRecord(tx, { patientId, xrayTypeId, origin: 'internal', userId })

      const res = await autoChargeXray(tx, { record, userId })

      const invoiceId = res.invoiceId
      if (!invoiceId) throw new Error('expected an invoice id')
      const inv = await tx.query.invoices.findFirst({ where: eq(invoices.id, invoiceId) })
      // The screen names the invoice it just raised ("Charged GH₵250.00 on invoice …").
      expect(inv?.invoiceNumber).toBeTruthy()
      expect(res.invoiceNumber).toBe(inv?.invoiceNumber)
    })
  })

  it('a direct (external) charge has no invoice, so no invoice number', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx)
      await makeXrayService(tx, { userId, xrayTypeId, amount: 12000 })
      const record = await makeXrayRecord(tx, { patientId, xrayTypeId, origin: 'external', userId })

      const res = await autoChargeXray(tx, { record, userId })

      expect(res.kind).toBe('direct')
      expect(res.invoiceNumber).toBeUndefined()
    })
  })

  it('external capture posts a direct receipt (DR 1000 cash / CR 4100 revenue)', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx)
      await makeXrayService(tx, { userId, xrayTypeId, amount: 12000 })
      const record = await makeXrayRecord(tx, {
        patientId,
        xrayTypeId,
        origin: 'external',
        userId,
      })

      const res = await autoChargeXray(tx, { record, userId })

      expect(res.charged).toBe(true)
      expect(res.kind).toBe('direct')
      expect(res.journalPosted).toBe(true)
      expect(res.amount).toBe(12000)

      // No invoice should be created for the external direct receipt.
      const inv = await tx.query.invoices.findFirst({
        where: eq(invoices.patientId, patientId),
      })
      expect(inv).toBeUndefined()

      // The direct receipt rides the `retail_sale` source type (no migration).
      const cash = await accountIdByCode(tx, '1000')
      const rev = await accountIdByCode(tx, '4100')
      const je = await tx.query.journalEntries.findFirst({
        where: and(
          eq(journalEntries.sourceDocType, 'retail_sale' as never),
          eq(journalEntries.isReversal, false)
        ),
        with: { lines: true },
      })
      const lines = (je as unknown as { lines: Line[] } | undefined)?.lines ?? []
      expectBalanced(lines)
      expect(debitOn(lines, cash)).toBe(12000)
      expect(creditOn(lines, rev)).toBe(12000)
    })
  })
})

describe.skipIf(noDb)('admin-v1 X-ray mini-report (§9.7)', () => {
  it('splits internal/external and reports catalog revenue', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx)
      await makeXrayService(tx, { userId, xrayTypeId, amount: 10000 })

      // Two internal + one external capture today, all priced at GHS 100.00.
      await makeXrayRecord(tx, { patientId, xrayTypeId, origin: 'internal', userId })
      await makeXrayRecord(tx, { patientId, xrayTypeId, origin: 'internal', userId })
      await makeXrayRecord(tx, { patientId, xrayTypeId, origin: 'external', userId })

      const summary = await getXrayDailySummary(tx, new Date())
      if (!summary) throw new Error('expected a summary')
      expect(summary.module).toBe('xrays')

      const metric = (label: string) => summary.metrics.find((m) => m.label === label)?.value
      expect(metric('Total')).toBe(3)
      expect(metric('Internal')).toBe(2)
      expect(metric('External')).toBe(1)
      // 3 × GHS 100.00 priced from the same catalog the auto-charge uses.
      expect(metric('Revenue')).toBe('GHS 300.00')
    })
  })

  // Fix round 1 (review Minor 3): where older data holds two active services for one type, the summary
  // must price a capture with the very service the auto-charge prices it with (`resolveXrayPrice`:
  // the oldest, then the lowest id), or the day's report disagrees with the invoices.
  /** The summary's revenue, in cents, as it reads before and after one capture is added. */
  async function revenueAddedBy(tx: DB, addCapture: () => Promise<void>): Promise<number> {
    const cents = (s: Awaited<ReturnType<typeof getXrayDailySummary>>) => {
      const text = String(s?.metrics.find((m) => m.label === 'Revenue')?.value ?? 'GHS 0.00')
      return Math.round(Number(text.replace('GHS ', '')) * 100)
    }
    const before = cents(await getXrayDailySummary(tx, new Date()))
    await addCapture()
    return cents(await getXrayDailySummary(tx, new Date())) - before
  }

  it('with two linked services the summary prices a capture with the oldest, as resolveXrayPrice does', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx)
      // The OLDER service has the higher id and the NEWER one the lower id, and the newer is inserted
      // first, so neither "lowest id" nor "first row back" can stand in for "oldest".
      await makeXrayService(tx, {
        userId,
        xrayTypeId,
        amount: 30000,
        createdAt: new Date('2026-06-01T10:00:00Z'),
        id: 'f0000000-0000-4000-8000-0000000000a1',
      })
      await makeXrayService(tx, {
        userId,
        xrayTypeId,
        amount: 25000,
        createdAt: new Date('2026-01-01T10:00:00Z'),
        id: 'f0000000-0000-4000-8000-0000000000b2',
      })

      const added = await revenueAddedBy(tx, async () => {
        await makeXrayRecord(tx, { patientId, xrayTypeId, origin: 'internal', userId })
      })

      const price = await resolveXrayPrice(tx, xrayTypeId)
      expect(price?.amount).toBe(25000)
      expect(added).toBe(25000)
      expect(added).toBe(price?.amount)
    })
  })

  it('with two linked services of the same age the summary prices a capture with the lower id', async () => {
    await withPostingRollback(async (tx) => {
      const userId = await anyUserId(tx)
      const patientId = await makePatient(tx)
      const xrayTypeId = await makeXrayType(tx)
      const sameMoment = new Date('2026-03-01T10:00:00Z')
      // The higher id goes in first, so only the id (not the order of insertion) can pick the lower one.
      await makeXrayService(tx, {
        userId,
        xrayTypeId,
        amount: 30000,
        createdAt: sameMoment,
        id: 'f0000000-0000-4000-8000-0000000000b2',
      })
      await makeXrayService(tx, {
        userId,
        xrayTypeId,
        amount: 25000,
        createdAt: sameMoment,
        id: 'f0000000-0000-4000-8000-0000000000a1',
      })

      const added = await revenueAddedBy(tx, async () => {
        await makeXrayRecord(tx, { patientId, xrayTypeId, origin: 'internal', userId })
      })

      const price = await resolveXrayPrice(tx, xrayTypeId)
      expect(price?.amount).toBe(25000)
      expect(added).toBe(price?.amount)
    })
  })
})
