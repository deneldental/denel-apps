/**
 * Task 8.21-B, B-2 (register P2-167) — "Create Supplemental Estimate" must supplement the plan it names.
 *
 * Live evidence (browser, 2026-11-24): the doctor's plan sheet opened the estimate sheet with `planId`, and the
 * estimate (INV-2026-00012, GHS 100, Consultation) carried `treatmentPlanId` = plan A. Reception's Confirm
 * never read that link: it built a NEW plan "Plan from Estimate INV-…" and a NEW case (CASE-00007) from the
 * estimate, and plan A kept its old total. The only code that added an issued estimate's lines to the plan it
 * names lived in `POST /api/invoices/:id/issue`, outside any transaction and with nothing against a second
 * append.
 *
 * Now ONE helper (`appendInvoiceToPlan`, lib/plan-supplement.ts) adds the lines as pending items of the named
 * plan, raises its total, and makes no plan and no case, when that plan is the SAME patient's and is going on
 * (`created`, `presented`, `accepted`, `in_progress`); otherwise the estimate gets a plan of its own, as it
 * always did. Reception's confirm, `POST /api/treatment-plans/from-invoice` and the issue route all use it, in
 * their own transaction, and a second request for the same invoice adds nothing.
 *
 * Fix round 1: `from-invoice` no longer adds the lines (it would double them: nothing records that an issued
 * estimate's lines are already on a plan), it answers 409 `ALREADY_SUPPLEMENTED`; a second confirm of one
 * estimate is refused 409 (tests/integration/worklist-confirm-twice.test.ts proves the money side); the lines
 * go onto the plan in line order, and each addition writes ONE audit row naming the plan.
 *
 * Real stack: the real app, real signed-in roles, a real database. Only SMS and Google Calendar are stubbed.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …`, so `sweepLeakedFixtures`
 * removes them (their plans, items, cases and invoices go with them, and the ledger entries of the invoices
 * are swept with them); the services and the logins are deleted in `afterAll`.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/plan-supplemental-estimate.test.ts
 */
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))

import type { DB } from '../../src/db'
import {
  auditLogs,
  invoiceLines,
  invoices,
  patientCases,
  patients,
  treatmentPlanItems,
  treatmentPlans,
} from '../../src/db/schema'
import { issueInvoice } from '../../src/lib/invoice-service'
import { ensureCaseForPlan } from '../../src/lib/patient-case-service'
import { getOrCreatePeriodFor } from '../../src/lib/period-service'
import {
  type CatalogService,
  deleteCatalogServices,
  makeCatalogService,
  sweepLeakedCatalogServices,
  sweepLeakedFixtures,
} from './_fixtures'
import { twoAtOnce } from './_invoice-race'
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
const db = localDb() as DB
const TAG = `plansupp-${Date.now()}`

const CONSULTATION = 10000 // GHS 100, the live estimate's single line
const SCALING = 15000

type Role = 'doctor' | 'receptionist' | 'admin'

let app: TestApp
const userIds: string[] = []
const userOf = {} as Record<Role, string>
const cookies = {} as Record<Role, string>
let consultation: CatalogService
let scaling: CatalogService
let count = 0

type Json = { [key: string]: unknown }
const call = (role: Role, method: string, path: string, body?: unknown) =>
  callAs(app, 'portal', cookies[role], method, path, body)
const data = (j: Record<string, unknown> | null) => (j?.data ?? null) as Json | null

async function newPatient(label: string): Promise<string> {
  const [p] = await db
    .insert(patients)
    .values({
      name: `IT PlanSupp ${TAG} ${label} ${++count}`,
      dob: new Date('1990-01-01'),
      gender: 'other',
      phone: '0240000092',
    })
    .returning({ id: patients.id })
  return p.id
}

const PLAN_A_TOTAL = 25000 + 30000

/** The patient's plan A: two pending items, a case, and the status asked for. */
async function makePlanA(patientId: string, status = 'accepted') {
  const [plan] = await db
    .insert(treatmentPlans)
    .values({
      patientId,
      title: 'Plan A',
      status,
      totalEstimated: PLAN_A_TOTAL,
      createdById: userOf.doctor,
    })
    .returning()
  await db.insert(treatmentPlanItems).values([
    {
      planId: plan.id,
      procedureName: 'Root canal',
      estimatedCost: 25000,
      status: 'pending',
      sortOrder: 0,
    },
    {
      planId: plan.id,
      procedureName: 'Crown',
      estimatedCost: 30000,
      status: 'pending',
      sortOrder: 1,
    },
  ])
  const patientCase = await ensureCaseForPlan(db, {
    planId: plan.id,
    patientId,
    createdById: userOf.doctor,
  })
  return { plan, patientCase }
}

/** The doctor's "Create Supplemental Estimate": a standalone draft for the patient that names the plan. */
async function supplementalEstimate(
  patientId: string,
  planId: string | null,
  lines: CatalogService[] = [consultation]
): Promise<string> {
  const res = await call('doctor', 'POST', '/api/invoices/estimate', {
    patientId,
    lines: lines.map((s) => ({ serviceId: s.serviceId })),
    ...(planId ? { planId } : {}),
  })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  return data(res.json)?.invoiceId as string
}

const confirm = (invoiceId: string, body: unknown = {}) =>
  call('receptionist', 'POST', `/api/worklist/${invoiceId}/confirm`, body)
const issueRoute = (invoiceId: string) =>
  call('receptionist', 'POST', `/api/invoices/${invoiceId}/issue`, {})

const itemsOf = (planId: string) =>
  db
    .select()
    .from(treatmentPlanItems)
    .where(eq(treatmentPlanItems.planId, planId))
    .orderBy(treatmentPlanItems.sortOrder)
const planRow = async (planId: string) =>
  (await db.select().from(treatmentPlans).where(eq(treatmentPlans.id, planId)))[0]
const plansOf = (patientId: string) =>
  db.select().from(treatmentPlans).where(eq(treatmentPlans.patientId, patientId))
const casesOf = (patientId: string) =>
  db.select().from(patientCases).where(eq(patientCases.patientId, patientId))
const invoiceRow = async (id: string) =>
  (await db.select().from(invoices).where(eq(invoices.id, id)))[0]

/**
 * Write the estimate's FIRST line again, so its row moves behind the second one in the table (an UPDATE always
 * makes a new row version, stored after the others): a read with no ORDER BY now answers the lines in the wrong
 * order, and only an ORDER BY on the line number puts them right.
 */
async function moveFirstLineBehindTheSecond(invoiceId: string) {
  const [first] = await db
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(invoiceLines.lineNumber)
  await db
    .update(invoiceLines)
    .set({ description: sql`${invoiceLines.description}` })
    .where(eq(invoiceLines.id, first.id))
}

/** What the audit rows that say "items were added to this plan" hold (the `changes` of each), oldest first. */
async function additionRowsOf(planId: string) {
  const rows = await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.entityId, planId), eq(auditLogs.module, 'medical_records')))
    .orderBy(auditLogs.createdAt)
  return rows
    .map((r) => r.changes as Record<string, unknown> | null)
    .filter((changes) => changes && 'addedFromInvoiceId' in changes)
}

describe.skipIf(skip)(
  'a supplemental estimate supplements the plan it names (local Postgres)',
  () => {
    beforeAll(async () => {
      vi.stubEnv('NODE_ENV', 'development')
      const { validateBackendEnv } = await import('../../src/config/env')
      validateBackendEnv()
      app = (await import('../../src/app')).app as unknown as TestApp
      await sweepLeakedFixtures()
      await sweepLeakedCatalogServices(db)
      await getOrCreatePeriodFor(db, new Date())

      for (const role of ['doctor', 'receptionist', 'admin'] as const) {
        const email = `${role}-${TAG}@plansupp.test`
        const id = await createLoginUser(db, {
          email,
          name: `PlanSupp ${role} ${TAG}`,
          roleId: role,
          baRole: role === 'admin' ? 'admin' : undefined,
        })
        userIds.push(id)
        userOf[role] = id
        cookies[role] = await signInAs(app, email, 'portal')
      }

      consultation = await makeCatalogService(db, {
        userId: userOf.admin,
        amount: CONSULTATION,
        nameSuffix: `consultation-${TAG}`,
      })
      scaling = await makeCatalogService(db, {
        userId: userOf.admin,
        amount: SCALING,
        nameSuffix: `scaling-${TAG}`,
      })
    }, 180_000)

    afterAll(async () => {
      vi.unstubAllEnvs()
      if (skip || !db) return
      // The patients go first: their plans, items, cases and invoices (and the ledger entries) go with them.
      await sweepLeakedFixtures()
      if (consultation && scaling) await deleteCatalogServices(db, [consultation, scaling])
      await deleteLoginUsers(db, userIds)
    })

    // ── Reception's Confirm ─────────────────────────────────────────────────────

    describe('reception confirms a supplemental estimate', () => {
      it('adds its line to the plan it names: three items, the new one pending, the total raised', async () => {
        const patientId = await newPatient('confirm')
        const { plan, patientCase } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id)

        const res = await confirm(invoiceId)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        const items = await itemsOf(plan.id)
        expect(items).toHaveLength(3)
        const added = items[2]
        expect(added.procedureName).toBe(consultation.name)
        expect(added.serviceId).toBe(consultation.serviceId)
        expect(added.estimatedCost).toBe(CONSULTATION)
        expect(added.status).toBe('pending')
        expect(added.sortOrder).toBeGreaterThan(items[1].sortOrder)
        expect((await planRow(plan.id)).totalEstimated).toBe(PLAN_A_TOTAL + CONSULTATION)
        // The two items it already had are as they were.
        expect(items.slice(0, 2).map((i) => [i.procedureName, i.estimatedCost])).toEqual([
          ['Root canal', 25000],
          ['Crown', 30000],
        ])
        // No new plan and no new case: the patient has the one plan and the one case they had.
        expect((await plansOf(patientId)).map((p) => p.id)).toEqual([plan.id])
        expect((await casesOf(patientId)).map((c) => c.id)).toEqual([patientCase.id])
        // The invoice is issued and keeps its link; no plan was built from it.
        const issued = await invoiceRow(invoiceId)
        expect(issued.status).toBe('issued')
        expect(issued.treatmentPlanId).toBe(plan.id)
        expect((await plansOf(patientId))[0].sourceInvoiceId).toBeNull()
      })

      it.each([
        'created',
        'presented',
        'accepted',
        'in_progress',
      ])('a %s plan is supplemented', async (status) => {
        const patientId = await newPatient(`status-${status}`)
        const { plan } = await makePlanA(patientId, status)
        const invoiceId = await supplementalEstimate(patientId, plan.id)

        const res = await confirm(invoiceId)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(await itemsOf(plan.id)).toHaveLength(3)
        expect(await plansOf(patientId)).toHaveLength(1)
      })

      it.each([
        'declined',
        'completed',
        'draft',
      ])('a %s plan is not: the estimate gets a plan and a case of its own, and the plan is untouched', async (status) => {
        const patientId = await newPatient(`status-${status}`)
        const { plan } = await makePlanA(patientId, status)
        const invoiceId = await supplementalEstimate(patientId, plan.id)

        const res = await confirm(invoiceId)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(await itemsOf(plan.id)).toHaveLength(2)
        expect((await planRow(plan.id)).totalEstimated).toBe(PLAN_A_TOTAL)
        const plans = await plansOf(patientId)
        expect(plans).toHaveLength(2)
        const own = plans.find((p) => p.sourceInvoiceId === invoiceId)
        expect(own, 'a plan was built from the estimate').toBeTruthy()
        expect(await itemsOf((own as { id: string }).id)).toHaveLength(1)
        expect(await casesOf(patientId)).toHaveLength(2)
      })

      it('an estimate that names ANOTHER patient’s plan gets its own plan and case; that plan is untouched', async () => {
        const owner = await newPatient('plan-owner')
        const { plan } = await makePlanA(owner)
        const patientId = await newPatient('plan-stranger')
        const invoiceId = await supplementalEstimate(patientId, plan.id)

        const res = await confirm(invoiceId)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(await itemsOf(plan.id)).toHaveLength(2)
        expect((await planRow(plan.id)).totalEstimated).toBe(PLAN_A_TOTAL)
        const plans = await plansOf(patientId)
        expect(plans).toHaveLength(1)
        expect(plans[0].sourceInvoiceId).toBe(invoiceId)
        expect(await casesOf(patientId)).toHaveLength(1)
      })

      it('an estimate that names no plan still gets its own plan and case', async () => {
        const patientId = await newPatient('no-plan')
        const invoiceId = await supplementalEstimate(patientId, null)

        const res = await confirm(invoiceId)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        const plans = await plansOf(patientId)
        expect(plans).toHaveLength(1)
        expect(plans[0].sourceInvoiceId).toBe(invoiceId)
        expect(plans[0].title).toMatch(/^Plan from Estimate INV-/)
        expect(await itemsOf(plans[0].id)).toHaveLength(1)
        expect(await casesOf(patientId)).toHaveLength(1)
      })

      it('a plan that does not exist (a stale id) is not appendable: the estimate gets its own plan', async () => {
        const patientId = await newPatient('missing-plan')
        const invoiceId = await supplementalEstimate(
          patientId,
          '00000000-0000-4000-8000-00000000dead'
        )

        const res = await confirm(invoiceId)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        const plans = await plansOf(patientId)
        expect(plans).toHaveLength(1)
        expect(plans[0].sourceInvoiceId).toBe(invoiceId)
      })

      it('a split confirm adds only the accepted lines, and the remainder still names the plan', async () => {
        const patientId = await newPatient('split')
        const { plan } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id, [consultation, scaling])
        const lines = await db
          .select()
          .from(invoiceLines)
          .where(eq(invoiceLines.invoiceId, invoiceId))
          .orderBy(invoiceLines.lineNumber)
        expect(lines).toHaveLength(2)

        const first = await confirm(invoiceId, { acceptedLineItemIds: [lines[0].id] })

        expect(first.status, JSON.stringify(first.json)).toBe(200)
        expect((await itemsOf(plan.id)).map((i) => i.estimatedCost)).toEqual([
          25000,
          30000,
          CONSULTATION,
        ])
        expect((await planRow(plan.id)).totalEstimated).toBe(PLAN_A_TOTAL + CONSULTATION)
        // The line left out is a draft of its own, and it still supplements plan A.
        const [remainder] = await db
          .select()
          .from(invoices)
          .where(and(eq(invoices.patientId, patientId), eq(invoices.status, 'draft')))
        expect(remainder.treatmentPlanId).toBe(plan.id)

        const second = await confirm(remainder.id)

        expect(second.status, JSON.stringify(second.json)).toBe(200)
        expect((await itemsOf(plan.id)).map((i) => i.estimatedCost)).toEqual([
          25000,
          30000,
          CONSULTATION,
          SCALING,
        ])
        expect((await planRow(plan.id)).totalEstimated).toBe(PLAN_A_TOTAL + CONSULTATION + SCALING)
        expect(await plansOf(patientId)).toHaveLength(1)
        expect(await casesOf(patientId)).toHaveLength(1)
      })

      it('adds the lines in line order, whatever order the rows were stored in (fix round 1)', async () => {
        const patientId = await newPatient('confirm-order')
        const { plan } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id, [consultation, scaling])
        await moveFirstLineBehindTheSecond(invoiceId)

        const res = await confirm(invoiceId)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect((await itemsOf(plan.id)).map((i) => i.procedureName)).toEqual([
          'Root canal',
          'Crown',
          consultation.name,
          scaling.name,
        ])
      })

      it('writes ONE audit row naming the plan: the estimate, how many items, how much, the new total (fix round 1)', async () => {
        const patientId = await newPatient('confirm-audit')
        const { plan } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id, [consultation, scaling])

        const res = await confirm(invoiceId)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(await additionRowsOf(plan.id)).toEqual([
          {
            addedFromInvoiceId: invoiceId,
            itemCount: 2,
            totalAdded: CONSULTATION + SCALING,
            newTotal: PLAN_A_TOTAL + CONSULTATION + SCALING,
          },
        ])
      })

      it('writes no such row when the estimate got a plan of its own instead', async () => {
        const patientId = await newPatient('confirm-no-audit')
        const { plan } = await makePlanA(patientId, 'declined')
        const invoiceId = await supplementalEstimate(patientId, plan.id)

        expect((await confirm(invoiceId)).status).toBe(200)

        expect(await additionRowsOf(plan.id)).toEqual([])
      })

      it('two confirms of one estimate at the same moment add its line once: the other is refused 409', async () => {
        const patientId = await newPatient('confirm-twice')
        const { plan } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id)

        const answers = await twoAtOnce(db, invoiceId, () => confirm(invoiceId))

        expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
        expect(await itemsOf(plan.id)).toHaveLength(3)
        expect((await planRow(plan.id)).totalEstimated).toBe(PLAN_A_TOTAL + CONSULTATION)
        expect(await plansOf(patientId)).toHaveLength(1)
        expect(await casesOf(patientId)).toHaveLength(1)
      })
    })

    // ── The issue route ─────────────────────────────────────────────────────────

    describe('POST /api/invoices/:id/issue', () => {
      it('adds the issued estimate’s lines to the plan it names, once', async () => {
        const patientId = await newPatient('issue')
        const { plan } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id)

        const res = await issueRoute(invoiceId)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(
          (await itemsOf(plan.id)).map((i) => [i.procedureName, i.estimatedCost, i.status])
        ).toEqual([
          ['Root canal', 25000, 'pending'],
          ['Crown', 30000, 'pending'],
          [consultation.name, CONSULTATION, 'pending'],
        ])
        expect((await planRow(plan.id)).totalEstimated).toBe(PLAN_A_TOTAL + CONSULTATION)
        // The issue route builds no plan and no case.
        expect(await plansOf(patientId)).toHaveLength(1)
        expect(await casesOf(patientId)).toHaveLength(1)
      })

      it('adds the lines in line order, whatever order the rows were stored in (fix round 1)', async () => {
        const patientId = await newPatient('issue-order')
        const { plan } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id, [consultation, scaling])
        await moveFirstLineBehindTheSecond(invoiceId)

        const res = await issueRoute(invoiceId)

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect((await itemsOf(plan.id)).map((i) => i.procedureName)).toEqual([
          'Root canal',
          'Crown',
          consultation.name,
          scaling.name,
        ])
      })

      it('writes ONE audit row naming the plan, and a second issue writes none (fix round 1)', async () => {
        const patientId = await newPatient('issue-audit')
        const { plan } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id, [consultation, scaling])

        expect((await issueRoute(invoiceId)).status).toBe(200)
        expect((await issueRoute(invoiceId)).status).toBe(200)

        expect(await additionRowsOf(plan.id)).toEqual([
          {
            addedFromInvoiceId: invoiceId,
            itemCount: 2,
            totalAdded: CONSULTATION + SCALING,
            newTotal: PLAN_A_TOTAL + CONSULTATION + SCALING,
          },
        ])
      })

      it('a second issue of the same invoice adds nothing: the issue is idempotent, so the append must be too', async () => {
        const patientId = await newPatient('issue-again')
        const { plan } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id)
        expect((await issueRoute(invoiceId)).status).toBe(200)

        const again = await issueRoute(invoiceId)

        // `issueInvoice` does not refuse an invoice that is already issued: it hands back the entry it posted.
        expect(again.status, JSON.stringify(again.json)).toBe(200)
        expect(await itemsOf(plan.id)).toHaveLength(3)
        expect((await planRow(plan.id)).totalEstimated).toBe(PLAN_A_TOTAL + CONSULTATION)
      })

      it('two issues of one draft at the same moment add its line once', async () => {
        const patientId = await newPatient('issue-twice')
        const { plan } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id)

        const answers = await twoAtOnce(db, invoiceId, () => issueRoute(invoiceId))

        expect(answers.map((a) => a.status)).toEqual([200, 200])
        expect(await itemsOf(plan.id)).toHaveLength(3)
        expect((await planRow(plan.id)).totalEstimated).toBe(PLAN_A_TOTAL + CONSULTATION)
      })

      it('does not add to another patient’s plan, nor to a plan that is declined', async () => {
        const owner = await newPatient('issue-owner')
        const { plan: foreign } = await makePlanA(owner)
        const stranger = await newPatient('issue-stranger')
        const strangerInvoice = await supplementalEstimate(stranger, foreign.id)
        const patientId = await newPatient('issue-declined')
        const { plan: declined } = await makePlanA(patientId, 'declined')
        const declinedInvoice = await supplementalEstimate(patientId, declined.id)

        expect((await issueRoute(strangerInvoice)).status).toBe(200)
        expect((await issueRoute(declinedInvoice)).status).toBe(200)

        expect(await itemsOf(foreign.id)).toHaveLength(2)
        expect((await planRow(foreign.id)).totalEstimated).toBe(PLAN_A_TOTAL)
        expect(await itemsOf(declined.id)).toHaveLength(2)
        expect((await planRow(declined.id)).totalEstimated).toBe(PLAN_A_TOTAL)
        // Both invoices were issued all the same.
        expect((await invoiceRow(strangerInvoice)).status).toBe('issued')
        expect((await invoiceRow(declinedInvoice)).status).toBe('issued')
      })

      it('is ONE transaction: if the append fails, the invoice stays a draft', async () => {
        const patientId = await newPatient('issue-atomic')
        const { plan } = await makePlanA(patientId)
        const invoiceId = await supplementalEstimate(patientId, plan.id)
        // A plan whose total is already at the integer column's limit: raising it fails after the issue.
        await db
          .update(treatmentPlans)
          .set({ totalEstimated: 2_147_483_000 })
          .where(eq(treatmentPlans.id, plan.id))

        const res = await issueRoute(invoiceId)

        expect(res.status).toBeGreaterThanOrEqual(400)
        expect((await invoiceRow(invoiceId)).status).toBe('draft')
        expect(await itemsOf(plan.id)).toHaveLength(2)
        expect((await planRow(plan.id)).totalEstimated).toBe(2_147_483_000)
      })
    })

    // ── POST /api/treatment-plans/from-invoice ──────────────────────────────────

    describe('POST /api/treatment-plans/from-invoice', () => {
      /** An issued estimate that nothing has added to a plan yet: issued by the service, not by a route. */
      async function issuedSupplement(patientId: string, planId: string | null) {
        const invoiceId = await supplementalEstimate(patientId, planId)
        await issueInvoice(db, invoiceId, userOf.admin)
        return invoiceId
      }

      it('an estimate that names a plan it can be added to is refused 409 ALREADY_SUPPLEMENTED, and nothing is written (fix round 1)', async () => {
        const patientId = await newPatient('from-invoice')
        const { plan, patientCase } = await makePlanA(patientId)
        const invoiceId = await issuedSupplement(patientId, plan.id)

        const res = await call('doctor', 'POST', '/api/treatment-plans/from-invoice', { invoiceId })

        expect(res.status, JSON.stringify(res.json)).toBe(409)
        expect(res.json?.code).toBe('ALREADY_SUPPLEMENTED')
        expect(String(res.json?.error)).toContain('was added to treatment plan "Plan A"')
        // Nothing moved: the plan has its two items and its total, no plan and no case was made.
        expect(await itemsOf(plan.id)).toHaveLength(2)
        expect((await planRow(plan.id)).totalEstimated).toBe(PLAN_A_TOTAL)
        expect((await plansOf(patientId)).map((p) => p.id)).toEqual([plan.id])
        expect((await casesOf(patientId)).map((c) => c.id)).toEqual([patientCase.id])
        expect(await additionRowsOf(plan.id)).toEqual([])
      })

      it.each([
        'created',
        'presented',
        'accepted',
        'in_progress',
      ])('is the same for a %s plan', async (status) => {
        const patientId = await newPatient(`from-invoice-${status}`)
        const { plan } = await makePlanA(patientId, status)
        const invoiceId = await issuedSupplement(patientId, plan.id)

        const res = await call('doctor', 'POST', '/api/treatment-plans/from-invoice', { invoiceId })

        expect(res.status, JSON.stringify(res.json)).toBe(409)
        expect(res.json?.code).toBe('ALREADY_SUPPLEMENTED')
      })

      it('another patient’s plan does not refuse it: the estimate gets its own plan and case', async () => {
        const owner = await newPatient('from-invoice-owner')
        const { plan } = await makePlanA(owner)
        const patientId = await newPatient('from-invoice-stranger')
        const invoiceId = await issuedSupplement(patientId, plan.id)

        const res = await call('doctor', 'POST', '/api/treatment-plans/from-invoice', { invoiceId })

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(await itemsOf(plan.id)).toHaveLength(2)
        const plans = await plansOf(patientId)
        expect(plans).toHaveLength(1)
        expect(plans[0].sourceInvoiceId).toBe(invoiceId)
      })

      it('a plan that cannot take it (declined) leaves the estimate its own plan and case, as before', async () => {
        const patientId = await newPatient('from-invoice-declined')
        const { plan } = await makePlanA(patientId, 'declined')
        const invoiceId = await issuedSupplement(patientId, plan.id)

        const res = await call('doctor', 'POST', '/api/treatment-plans/from-invoice', { invoiceId })

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(data(res.json)?.id).not.toBe(plan.id)
        expect(await itemsOf(plan.id)).toHaveLength(2)
        const plans = await plansOf(patientId)
        expect(plans).toHaveLength(2)
        expect(plans.some((p) => p.sourceInvoiceId === invoiceId)).toBe(true)
        expect(await casesOf(patientId)).toHaveLength(2)
      })

      it('an estimate that names no plan still becomes a plan of its own', async () => {
        const patientId = await newPatient('from-invoice-plain')
        const invoiceId = await issuedSupplement(patientId, null)

        const res = await call('doctor', 'POST', '/api/treatment-plans/from-invoice', { invoiceId })

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        const plans = await plansOf(patientId)
        expect(plans).toHaveLength(1)
        expect(plans[0].sourceInvoiceId).toBe(invoiceId)
        expect(data(res.json)?.caseNumber).toMatch(/^CASE-/)
      })
    })
  }
)
