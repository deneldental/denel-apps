/**
 * P2-288 (the owner's decision of 2026-12-07): only an administrator confirms a petty-cash expense above the
 * limit. On the real stack: real sign-ins (an administrator and a receptionist), the real routes and the
 * real petty-cash policy of this database (Settings → Finance → Petty Cash Policy, "Single Disbursement
 * Approval Threshold").
 *
 * Before: `setConfirmation` (routes/petty-cash.ts) let anyone who holds `expenses:update` confirm any
 * petty-cash expense, so the receptionist could confirm her own expense above the limit; and an edit that
 * raised a confirmed (for example auto-confirmed) expense above the limit kept it Confirmed, a confirmation
 * no administrator gave. Flag stays open to the front desk (the owner decided about Confirm only).
 *
 * ── Safety ── commits one expense category `IT petty …` (petty cash, no ledger account) and expenses in
 * it with status `pending`, never `paid`, so none is posted to the books (`ensureExpensePosted` posts only a
 * paid expense); afterAll deletes them and the two logins. Local Postgres only.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/petty-cash-over-limit-confirm.test.ts
 */
import { cedisToPesewas } from '@denel/utils'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))

import type { DB } from '../../src/db'
import { expenseCategories, expenses } from '../../src/db/schema'
import { getPettyCashPolicy } from '../../src/lib/settings-store'
import { waitForBlockedSessions } from './_fixtures'
import {
  callAs,
  createLoginUser,
  deleteLoginUsers,
  hasBackendSecrets,
  isLocalDb,
  localDb,
  signInAs,
  type TestApp,
} from './_session'

const skip = !(isLocalDb && hasBackendSecrets)
const APP_BOOT_TIMEOUT_MS = 180_000
const db = localDb() as DB

const ONLY_AN_ADMINISTRATOR =
  'Only an administrator can confirm an expense above the petty-cash limit.'
const CATEGORY = `IT petty ${Date.now()}`
let app: TestApp
let adminCookie = ''
let adminId = ''
let recepCookie = ''
let recepId = ''
/** This database's approval limit, in pesewas. */
let limit = 0

const as = (cookie: string, method: string, path: string, body?: unknown) =>
  callAs(app, 'portal', cookie, method, path, body)
const confirm = (cookie: string, id: string) =>
  as(cookie, 'PATCH', `/api/petty-cash/transactions/${id}/confirm`, { note: 'Checked the receipt' })

async function makeExpense(
  amount: number,
  review: 'pending' | 'confirmed' | 'flagged' = 'pending'
): Promise<string> {
  const [row] = await db
    .insert(expenses)
    .values({
      category: CATEGORY,
      amount,
      status: 'pending',
      paymentMethod: 'cash',
      createdById: recepId,
      confirmationStatus: review,
      confirmedById: review === 'pending' ? null : recepId,
      confirmedAt: review === 'pending' ? null : new Date(),
      confirmationNote: review === 'pending' ? null : 'Auto-confirmed: at or below the limit',
    })
    .returning({ id: expenses.id })
  return row.id
}

async function review(id: string) {
  const [row] = await db
    .select({
      amount: expenses.amount,
      confirmationStatus: expenses.confirmationStatus,
      confirmedById: expenses.confirmedById,
      confirmedAt: expenses.confirmedAt,
      confirmationNote: expenses.confirmationNote,
    })
    .from(expenses)
    .where(eq(expenses.id, id))
  return row
}

describe.skipIf(skip)(
  'petty cash above the limit is confirmed by an administrator only (P2-288)',
  () => {
    beforeAll(async () => {
      vi.stubEnv('NODE_ENV', 'development')
      const { validateBackendEnv } = await import('../../src/config/env')
      validateBackendEnv()
      app = (await import('../../src/app')).app as unknown as TestApp

      limit = cedisToPesewas((await getPettyCashPolicy(db)).singleApprovalLimit)
      await db.insert(expenseCategories).values({ name: CATEGORY, isPettyCash: true })

      const stamp = Date.now()
      adminId = await createLoginUser(db, {
        email: `admin-${stamp}@petty.test`,
        name: 'Petty admin',
        roleId: 'admin',
        baRole: 'admin',
      })
      recepId = await createLoginUser(db, {
        email: `recep-${stamp}@petty.test`,
        name: 'Petty recep',
        roleId: 'receptionist',
      })
      adminCookie = await signInAs(app, `admin-${stamp}@petty.test`, 'portal')
      recepCookie = await signInAs(app, `recep-${stamp}@petty.test`, 'portal')
    }, APP_BOOT_TIMEOUT_MS)

    afterAll(async () => {
      await db.delete(expenses).where(eq(expenses.category, CATEGORY))
      await db.delete(expenseCategories).where(eq(expenseCategories.name, CATEGORY))
      await deleteLoginUsers(db, [adminId, recepId].filter(Boolean))
    })

    it('reads a limit from this database that leaves room on both sides', () => {
      expect(limit).toBeGreaterThan(100)
    })

    describe('Confirm', () => {
      it('refuses the receptionist on an expense above the limit, with a sentence, and changes nothing', async () => {
        const id = await makeExpense(limit + 1)

        const res = await confirm(recepCookie, id)

        expect(res.status).toBe(403)
        expect(res.json).toMatchObject({ code: 'ADMINISTRATOR_ONLY', error: ONLY_AN_ADMINISTRATOR })
        expect(await review(id)).toMatchObject({
          confirmationStatus: 'pending',
          confirmedById: null,
          confirmedAt: null,
          confirmationNote: null,
        })
      })

      it('lets the receptionist confirm an expense at the limit', async () => {
        const id = await makeExpense(limit)

        const res = await confirm(recepCookie, id)

        expect(res.status).toBe(200)
        expect(await review(id)).toMatchObject({
          confirmationStatus: 'confirmed',
          confirmedById: recepId,
          confirmationNote: 'Checked the receipt',
        })
      })

      it('lets the administrator confirm an expense above the limit', async () => {
        const id = await makeExpense(limit + 1)

        const res = await confirm(adminCookie, id)

        expect(res.status).toBe(200)
        expect(await review(id)).toMatchObject({
          confirmationStatus: 'confirmed',
          confirmedById: adminId,
        })
      })

      it('answers 404 for an expense that does not exist', async () => {
        const res = await confirm(recepCookie, crypto.randomUUID())

        expect(res.status).toBe(404)
      })
    })

    describe('Flag stays open to the front desk', () => {
      it('lets the receptionist flag an expense above the limit; confirming it is still refused', async () => {
        const id = await makeExpense(limit + 1)

        const flagged = await as(recepCookie, 'PATCH', `/api/petty-cash/transactions/${id}/flag`, {
          reason: 'The receipt is missing',
        })
        expect(flagged.status).toBe(200)
        expect(await review(id)).toMatchObject({
          confirmationStatus: 'flagged',
          confirmedById: recepId,
        })

        const res = await confirm(recepCookie, id)
        expect(res.status).toBe(403)
        expect(res.json).toMatchObject({ code: 'ADMINISTRATOR_ONLY' })
        expect(await review(id)).toMatchObject({
          confirmationStatus: 'flagged',
          confirmationNote: 'The receipt is missing',
        })
      })
    })

    describe('an edit that takes a confirmed expense above the limit', () => {
      it('sends it back to Pending when the receptionist raises it', async () => {
        const id = await makeExpense(limit, 'confirmed')

        const res = await as(recepCookie, 'PATCH', `/api/expenses/${id}`, { amount: limit + 1 })

        expect(res.status).toBe(200)
        expect(await review(id)).toMatchObject({
          amount: limit + 1,
          confirmationStatus: 'pending',
          confirmedById: null,
          confirmedAt: null,
          confirmationNote: null,
        })
      })

      it('sends it back to Pending when the administrator raises it too: the confirmation was for the old amount', async () => {
        const id = await makeExpense(limit + 1, 'confirmed')

        const res = await as(adminCookie, 'PATCH', `/api/expenses/${id}`, { amount: limit + 2 })

        expect(res.status).toBe(200)
        expect(await review(id)).toMatchObject({ amount: limit + 2, confirmationStatus: 'pending' })
      })

      it('leaves it confirmed when the new amount is within the limit', async () => {
        const id = await makeExpense(limit - 100, 'confirmed')

        const res = await as(recepCookie, 'PATCH', `/api/expenses/${id}`, { amount: limit })

        expect(res.status).toBe(200)
        expect(await review(id)).toMatchObject({
          amount: limit,
          confirmationStatus: 'confirmed',
          confirmedById: recepId,
        })
      })

      it('leaves a flagged expense flagged', async () => {
        const id = await makeExpense(limit, 'flagged')

        const res = await as(recepCookie, 'PATCH', `/api/expenses/${id}`, { amount: limit + 1 })

        expect(res.status).toBe(200)
        expect(await review(id)).toMatchObject({ amount: limit + 1, confirmationStatus: 'flagged' })
      })

      it('leaves it confirmed when the edit does not change the amount', async () => {
        const id = await makeExpense(limit + 1, 'confirmed')

        const res = await as(recepCookie, 'PATCH', `/api/expenses/${id}`, {
          amount: limit + 1,
          description: 'Fuel for the generator',
        })

        expect(res.status).toBe(200)
        expect(await review(id)).toMatchObject({
          confirmationStatus: 'confirmed',
          confirmedById: recepId,
        })
      })

      it('sends it back even when a Confirm lands between the edit’s read and its write', async () => {
        // The race the security review of 2026-12-07 found: the edit read the expense while it was Pending,
        // a Confirm (at an amount within the limit, so the front desk may) committed, and the edit then
        // wrote an amount above the limit, leaving it Confirmed above the limit with no administrator. The
        // Confirm is held open on the expense's row until the edit is provably waiting for that row, so the
        // edit's read sees Pending and its write meets Confirmed: the reset must be judged by the write.
        const id = await makeExpense(limit)
        let release!: () => void
        const released = new Promise<void>((resolve) => {
          release = resolve
        })
        let held!: () => void
        const isHeld = new Promise<void>((resolve) => {
          held = resolve
        })
        const confirmMeanwhile = db.transaction(async (tx) => {
          await tx
            .update(expenses)
            .set({
              confirmationStatus: 'confirmed',
              confirmedById: recepId,
              confirmedAt: new Date(),
              confirmationNote: 'Confirmed while the edit was on its way',
            })
            .where(eq(expenses.id, id))
          held()
          await released
        })
        confirmMeanwhile.catch(() => held())
        await isHeld

        const edit = as(recepCookie, 'PATCH', `/api/expenses/${id}`, { amount: limit + 1 })
        try {
          await waitForBlockedSessions(1)
        } finally {
          release()
          await confirmMeanwhile
        }
        const res = await edit

        expect(res.status).toBe(200)
        expect(await review(id)).toMatchObject({
          amount: limit + 1,
          confirmationStatus: 'pending',
          confirmedById: null,
          confirmedAt: null,
          confirmationNote: null,
        })
      })
    })
  }
)
