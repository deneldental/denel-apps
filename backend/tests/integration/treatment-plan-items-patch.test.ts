/**
 * Task 8.21-B, B-1 (register P2-165, "OBS-5") — changing a plan item's status through
 * `PATCH /api/treatment-plans/:id` must not replace the plan's items.
 *
 * Live evidence (browser, 2026-11-24): on a plan made from a discounted estimate (Filling GHS 200 less
 * 10 % = 180, Extraction GHS 150 plus a GHS 400 surcharge = 550: items 18000 and 55000 pesewas, total 73000)
 * one status change in the plan sheet turned both items into NEW rows priced from the catalogue (20000 and
 * 15000) and the plan total from 73000 to 35000. The route's `items` branch deleted every item and inserted
 * `resolveCatalogPlanItems` copies, so everything that held an item id (a case stage's "Related Plan Item"),
 * and the item's `appointmentId`, `patientCaseId` and `createdAt`, was lost, and the payment gate (which the
 * item route applies) was skipped.
 *
 * The rules now (DB-free twin: tests/routes/treatment-plans-items-patch.test.ts):
 *  - an item with the id of one of THIS plan's items is updated in place (status, notes, tooth, phase, order);
 *  - an item with no id is inserted from the catalogue; an item the body leaves out is deleted, but refused
 *    (409 PLAN_ITEM_IN_USE) while a live case stage points at it; an id of another plan is a 400;
 *  - the total is the SUM of the final items, read back; a status that CHANGES to a delivery status goes
 *    through the treatment payment gate; the whole replace is ONE transaction.
 *
 * Fix round 2: a NEW item that arrives `scheduled` or `completed` is gated too (F-1), and
 * `PATCH /api/treatment-plans/items/:itemId` finds the item through its plan with the archived-patient
 * condition and audits a change of status (F-2).
 *
 * Real stack: the real app, real signed-in roles, a real database. The gate is the real one wrapped in a spy
 * (its mode is the owner's setting and is never changed here); only SMS is stubbed.
 *
 * ── Safety ── commits fixtures; local Postgres only. Patients are named `IT …`, so `sweepLeakedFixtures`
 * removes them (their plans, items, cases and stages go with them); the services and the logins are deleted
 * in `afterAll`.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/treatment-plan-items-patch.test.ts
 */
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))
// The real gate, in a spy: a test can see how it was asked and, for one call, make it refuse.
vi.mock('../../src/lib/treatment-gate', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/treatment-gate')>()
  return { ...real, gateByPlan: vi.fn(real.gateByPlan) }
})

import type { DB } from '../../src/db'
import {
  auditLogs,
  caseStages,
  patientCases,
  patients,
  treatmentPlanItems,
  treatmentPlans,
} from '../../src/db/schema'
import { insertCase } from '../../src/lib/patient-case-service'
import { gateByPlan } from '../../src/lib/treatment-gate'
import {
  type CatalogService,
  deleteCatalogServices,
  makeCatalogService,
  sweepLeakedCatalogServices,
  sweepLeakedFixtures,
} from './_fixtures'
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
const TAG = `planitems-${Date.now()}`

const FILLING_CATALOGUE = 20000
const EXTRACTION_CATALOGUE = 15000
// What the patient was quoted: a discounted filling and a surcharged extraction (not the catalogue's prices).
const FILLING_QUOTED = 18000
const EXTRACTION_QUOTED = 55000

let app: TestApp
const userIds: string[] = []
let doctorCookie = ''
let adminCookie = ''
let doctorUser = ''
let filling: CatalogService
let extraction: CatalogService
let count = 0

type Json = { [key: string]: unknown }
const data = (j: Record<string, unknown> | null) => (j?.data ?? null) as Json | null

async function newPatient(label: string): Promise<string> {
  const [p] = await db
    .insert(patients)
    .values({
      name: `IT PlanItems ${TAG} ${label} ${++count}`,
      dob: new Date('1990-01-01'),
      gender: 'other',
      phone: '0240000091',
    })
    .returning({ id: patients.id })
  return p.id
}

const CREATED_AT = new Date('2026-11-01T08:00:00.000Z')

/** A plan of the patient with the two quoted items (and the links a scheduled, case-bound item holds). */
async function makePlan(patientId: string) {
  const patientCase = await insertCase(db, { patientId, status: 'open', createdById: doctorUser })
  const appointmentId = randomUUID()
  const [plan] = await db
    .insert(treatmentPlans)
    .values({
      patientId,
      title: 'Plan from Estimate IT',
      status: 'accepted',
      totalEstimated: FILLING_QUOTED + EXTRACTION_QUOTED,
      createdById: doctorUser,
    })
    .returning()
  const [first, second] = await db
    .insert(treatmentPlanItems)
    .values([
      {
        planId: plan.id,
        serviceId: filling.serviceId,
        procedureName: 'Filling (10 % off)',
        estimatedCost: FILLING_QUOTED,
        status: 'pending',
        sortOrder: 0,
        appointmentId,
        patientCaseId: patientCase.id,
        notes: 'upper left',
        createdAt: CREATED_AT,
      },
      {
        planId: plan.id,
        serviceId: extraction.serviceId,
        procedureName: 'Extraction (with surcharge)',
        estimatedCost: EXTRACTION_QUOTED,
        status: 'pending',
        sortOrder: 1,
        createdAt: CREATED_AT,
      },
    ])
    .returning()
  return { plan, first, second, patientCase, appointmentId }
}

const itemsOf = (planId: string) =>
  db
    .select()
    .from(treatmentPlanItems)
    .where(eq(treatmentPlanItems.planId, planId))
    .orderBy(treatmentPlanItems.sortOrder)
const planRow = async (planId: string) =>
  (await db.select().from(treatmentPlans).where(eq(treatmentPlans.id, planId)))[0]

/** What the plan sheet read from `GET /api/treatment-plans/:id`: the full rows, as JSON. */
async function loadedItems(cookie: string, planId: string) {
  const res = await callAs(app, 'portal', cookie, 'GET', `/api/treatment-plans/${planId}`)
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  return (data(res.json)?.items ?? []) as Array<Record<string, unknown> & { id: string }>
}

/** `items` as the plan sheet sends them: every item as it was loaded, the ones named in `change` changed. */
function asLoaded(
  loaded: Array<Record<string, unknown> & { id: string }>,
  change: Record<string, Record<string, unknown>> = {}
) {
  return loaded.map((it) => ({ ...it, ...(change[it.id] ?? {}) }))
}

const patchPlan = (cookie: string, planId: string, body: unknown) =>
  callAs(app, 'portal', cookie, 'PATCH', `/api/treatment-plans/${planId}`, body)

describe.skipIf(skip)(
  'plan items are changed in place, never replaced by copies (local Postgres)',
  () => {
    beforeAll(async () => {
      vi.stubEnv('NODE_ENV', 'development')
      const { validateBackendEnv } = await import('../../src/config/env')
      validateBackendEnv()
      app = (await import('../../src/app')).app as unknown as TestApp
      await sweepLeakedFixtures()
      await sweepLeakedCatalogServices(db)

      for (const [key, roleId, baRole] of [
        ['doctor', 'doctor', undefined],
        ['admin', 'admin', 'admin'],
      ] as const) {
        const email = `${key}-${TAG}@planitems.test`
        const id = await createLoginUser(db, { email, name: `PlanItems ${key}`, roleId, baRole })
        userIds.push(id)
        if (key === 'doctor') {
          doctorUser = id
          doctorCookie = await signInAs(app, email, 'portal')
        } else {
          adminCookie = await signInAs(app, email, 'portal')
        }
      }

      filling = await makeCatalogService(db, {
        userId: doctorUser,
        amount: FILLING_CATALOGUE,
        nameSuffix: `filling-${TAG}`,
      })
      extraction = await makeCatalogService(db, {
        userId: doctorUser,
        amount: EXTRACTION_CATALOGUE,
        nameSuffix: `extraction-${TAG}`,
      })
    }, 180_000)

    beforeEach(() => {
      vi.mocked(gateByPlan).mockClear()
    })

    afterAll(async () => {
      vi.unstubAllEnvs()
      if (skip || !db) return
      // The patients go first: their plans, items, cases and stages go with them.
      await sweepLeakedFixtures()
      if (filling && extraction) await deleteCatalogServices(db, [filling, extraction])
      await deleteLoginUsers(db, userIds)
    })

    it('the fixture really quotes prices that differ from the catalogue', async () => {
      const patientId = await newPatient('fixture')
      const { first, second } = await makePlan(patientId)
      expect(first.estimatedCost).toBe(FILLING_QUOTED)
      expect(second.estimatedCost).toBe(EXTRACTION_QUOTED)
      expect(FILLING_QUOTED).not.toBe(FILLING_CATALOGUE)
      expect(EXTRACTION_QUOTED).not.toBe(EXTRACTION_CATALOGUE)
    })

    it('a status-only items PATCH, as the plan sheet sent it, changes the status and nothing else', async () => {
      const patientId = await newPatient('status-only')
      const { plan, first, second, patientCase, appointmentId } = await makePlan(patientId)
      const loaded = await loadedItems(doctorCookie, plan.id)

      // The old sheet's request: every item as loaded, the changed one with its new status.
      const res = await patchPlan(doctorCookie, plan.id, {
        items: asLoaded(loaded, { [first.id]: { status: 'cancelled' } }),
      })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      const after = await itemsOf(plan.id)
      // The same two rows: same ids, same quoted prices, same links, same creation time.
      expect(after.map((i) => i.id)).toEqual([first.id, second.id])
      expect(after.map((i) => i.estimatedCost)).toEqual([FILLING_QUOTED, EXTRACTION_QUOTED])
      expect(after.map((i) => i.procedureName)).toEqual([
        'Filling (10 % off)',
        'Extraction (with surcharge)',
      ])
      expect(after[0].appointmentId).toBe(appointmentId)
      expect(after[0].patientCaseId).toBe(patientCase.id)
      expect(after[0].createdAt.toISOString()).toBe(CREATED_AT.toISOString())
      expect(after[0].notes).toBe('upper left')
      expect(after.map((i) => i.status)).toEqual(['cancelled', 'pending'])
      expect((await planRow(plan.id)).totalEstimated).toBe(FILLING_QUOTED + EXTRACTION_QUOTED)
      expect(Number(data(res.json)?.totalEstimated)).toBe(73000)
    })

    it('the plan keeps its quoted total (GHS 730), not the catalogue’s (GHS 350), after a status change', async () => {
      const patientId = await newPatient('quoted-total')
      const { plan, first } = await makePlan(patientId)
      const loaded = await loadedItems(doctorCookie, plan.id)

      const res = await patchPlan(doctorCookie, plan.id, {
        items: asLoaded(loaded, { [first.id]: { status: 'cancelled' } }),
      })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect((await itemsOf(plan.id)).map((i) => i.estimatedCost)).toEqual([
        FILLING_QUOTED,
        EXTRACTION_QUOTED,
      ])
      expect((await planRow(plan.id)).totalEstimated).toBe(73000)
      expect(FILLING_CATALOGUE + EXTRACTION_CATALOGUE).toBe(35000)
    })

    it('a body that carries other names, prices and links for an existing item changes none of them', async () => {
      const patientId = await newPatient('ignored-columns')
      const { plan, first, second, patientCase } = await makePlan(patientId)
      const loaded = await loadedItems(doctorCookie, plan.id)

      const res = await patchPlan(doctorCookie, plan.id, {
        items: asLoaded(loaded, {
          [first.id]: {
            status: 'cancelled',
            procedureName: 'Renamed in the body',
            estimatedCost: 1,
            serviceId: extraction.serviceId,
            appointmentId: randomUUID(),
            patientCaseId: randomUUID(),
            createdAt: '2000-01-01T00:00:00.000Z',
          },
        }),
      })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      const [a, b] = await itemsOf(plan.id)
      expect(a.procedureName).toBe('Filling (10 % off)')
      expect(a.estimatedCost).toBe(FILLING_QUOTED)
      expect(a.serviceId).toBe(filling.serviceId)
      expect(a.patientCaseId).toBe(patientCase.id)
      expect(a.createdAt.toISOString()).toBe(CREATED_AT.toISOString())
      expect(a.status).toBe('cancelled')
      expect(b.id).toBe(second.id)
      expect((await planRow(plan.id)).totalEstimated).toBe(73000)
    })

    it('notes, tooth, phase and order are updated in place; the quoted price stays', async () => {
      const patientId = await newPatient('editable')
      const { plan, first, second } = await makePlan(patientId)
      const loaded = await loadedItems(doctorCookie, plan.id)

      const res = await patchPlan(doctorCookie, plan.id, {
        items: asLoaded(loaded, {
          [first.id]: { notes: 'crown first', toothNumber: 26, phase: 2, sortOrder: 4 },
          [second.id]: { notes: null },
        }),
      })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      const after = await itemsOf(plan.id)
      const a = after.find((i) => i.id === first.id)
      expect(a).toMatchObject({
        notes: 'crown first',
        toothNumber: 26,
        phase: 2,
        sortOrder: 4,
        estimatedCost: FILLING_QUOTED,
      })
      expect(after.find((i) => i.id === second.id)?.estimatedCost).toBe(EXTRACTION_QUOTED)
    })

    it('an item with no id is inserted at its catalogue price, and the total counts it', async () => {
      const patientId = await newPatient('added')
      const { plan, first, second } = await makePlan(patientId)
      const loaded = await loadedItems(doctorCookie, plan.id)

      const res = await patchPlan(doctorCookie, plan.id, {
        items: [
          ...asLoaded(loaded),
          // The typed name and cost are what the catalogue replaces, as for any new plan item.
          { serviceId: filling.serviceId, procedureName: 'typed', estimatedCost: 1 },
        ],
      })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      const after = await itemsOf(plan.id)
      expect(after).toHaveLength(3)
      expect(after.slice(0, 2).map((i) => i.id)).toEqual([first.id, second.id])
      const added = after[2]
      expect(added.id).not.toBe(first.id)
      expect(added.estimatedCost).toBe(FILLING_CATALOGUE)
      expect(added.procedureName).toBe(filling.name)
      expect(added.status).toBe('pending')
      expect(added.sortOrder).toBeGreaterThan(second.sortOrder)
      expect((await planRow(plan.id)).totalEstimated).toBe(
        FILLING_QUOTED + EXTRACTION_QUOTED + FILLING_CATALOGUE
      )
    })

    it('an item the body does not mention is deleted, and the total is what is left', async () => {
      const patientId = await newPatient('removed')
      const { plan, first, second } = await makePlan(patientId)
      const loaded = await loadedItems(doctorCookie, plan.id)

      const res = await patchPlan(doctorCookie, plan.id, { items: asLoaded([loaded[0]]) })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      const after = await itemsOf(plan.id)
      expect(after.map((i) => i.id)).toEqual([first.id])
      expect(after.some((i) => i.id === second.id)).toBe(false)
      expect((await planRow(plan.id)).totalEstimated).toBe(FILLING_QUOTED)
    })

    it('an item id that belongs to another plan is a 400 and nothing changes', async () => {
      const patientId = await newPatient('foreign-id')
      const { plan, first, second } = await makePlan(patientId)
      const other = await makePlan(await newPatient('foreign-owner'))
      const loaded = await loadedItems(doctorCookie, plan.id)
      const foreign = (await loadedItems(doctorCookie, other.plan.id))[0]

      const res = await patchPlan(doctorCookie, plan.id, {
        items: [...asLoaded(loaded, { [first.id]: { status: 'cancelled' } }), foreign],
      })

      expect(res.status).toBe(400)
      const after = await itemsOf(plan.id)
      expect(after.map((i) => [i.id, i.status])).toEqual([
        [first.id, 'pending'],
        [second.id, 'pending'],
      ])
      // The other plan's item is where it was.
      expect((await itemsOf(other.plan.id)).map((i) => i.id)).toEqual([
        other.first.id,
        other.second.id,
      ])
    })

    it('a replace that would delete an item a live case stage points at is a 409 PLAN_ITEM_IN_USE', async () => {
      const patientId = await newPatient('in-use')
      const { plan, first, second, patientCase } = await makePlan(patientId)
      await db.insert(caseStages).values({
        caseId: patientCase.id,
        stageType: 'review',
        data: {},
        visitDate: '2026-11-24',
        planItemId: second.id,
        createdById: doctorUser,
      })

      const loaded = await loadedItems(doctorCookie, plan.id)

      const res = await patchPlan(doctorCookie, plan.id, { items: asLoaded([loaded[0]]) })

      expect(res.status, JSON.stringify(res.json)).toBe(409)
      expect(res.json?.code).toBe('PLAN_ITEM_IN_USE')
      expect(String(res.json?.error)).toContain('Extraction')
      // Nothing changed: both items, the stage still points at its item, the total is as it was.
      expect((await itemsOf(plan.id)).map((i) => i.id)).toEqual([first.id, second.id])
      const [stage] = await db
        .select()
        .from(caseStages)
        .where(eq(caseStages.caseId, patientCase.id))
      expect(stage.planItemId).toBe(second.id)
      expect((await planRow(plan.id)).totalEstimated).toBe(73000)
    })

    it('a stage that was removed (soft-deleted) no longer holds its item', async () => {
      const patientId = await newPatient('in-use-removed')
      const { plan, first, second, patientCase } = await makePlan(patientId)
      await db.insert(caseStages).values({
        caseId: patientCase.id,
        stageType: 'review',
        data: {},
        visitDate: '2026-11-24',
        planItemId: second.id,
        createdById: doctorUser,
        deletedAt: new Date(),
      })

      const loaded = await loadedItems(doctorCookie, plan.id)

      const res = await patchPlan(doctorCookie, plan.id, { items: asLoaded([loaded[0]]) })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect((await itemsOf(plan.id)).map((i) => i.id)).toEqual([first.id])
    })

    it('a stage of a case that was deleted does not hold its item either (fix round 1)', async () => {
      const patientId = await newPatient('in-use-deleted-case')
      const { plan, first, second, patientCase } = await makePlan(patientId)
      await db.insert(caseStages).values({
        caseId: patientCase.id,
        stageType: 'review',
        data: {},
        visitDate: '2026-11-24',
        planItemId: second.id,
        createdById: doctorUser,
      })
      // The case is soft-deleted: its stages stay in the table, not removed themselves, in a case nobody sees.
      await db
        .update(patientCases)
        .set({ deletedAt: new Date() })
        .where(eq(patientCases.id, patientCase.id))
      const loaded = await loadedItems(doctorCookie, plan.id)

      const res = await patchPlan(doctorCookie, plan.id, { items: asLoaded([loaded[0]]) })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect((await itemsOf(plan.id)).map((i) => i.id)).toEqual([first.id])
    })

    it('a header-only PATCH leaves the items and the total alone', async () => {
      const patientId = await newPatient('header-only')
      const { plan, first, second } = await makePlan(patientId)

      const res = await patchPlan(doctorCookie, plan.id, { title: 'A better title' })

      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect((await itemsOf(plan.id)).map((i) => [i.id, i.estimatedCost])).toEqual([
        [first.id, FILLING_QUOTED],
        [second.id, EXTRACTION_QUOTED],
      ])
      const row = await planRow(plan.id)
      expect(row.title).toBe('A better title')
      expect(row.totalEstimated).toBe(73000)
    })

    describe('the treatment payment gate', () => {
      it('a status that CHANGES to a delivery status is gated like the item route: same arguments', async () => {
        const patientId = await newPatient('gate-args')
        const { plan, first } = await makePlan(patientId)
        const loaded = await loadedItems(doctorCookie, plan.id)

        const res = await patchPlan(doctorCookie, plan.id, {
          items: asLoaded(loaded, { [first.id]: { status: 'scheduled' } }),
        })

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(gateByPlan).toHaveBeenCalledTimes(1)
        expect(gateByPlan).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: doctorUser,
            isAdmin: false,
            override: false,
            overrideReason: null,
            action: 'plan_item:scheduled',
            entityId: first.id,
          }),
          plan.id
        )
      })

      it('an administrator’s override and reason travel from the body to the gate', async () => {
        const patientId = await newPatient('gate-override')
        const { plan, first } = await makePlan(patientId)
        const loaded = await loadedItems(adminCookie, plan.id)

        const res = await patchPlan(adminCookie, plan.id, {
          items: asLoaded(loaded, { [first.id]: { status: 'completed' } }),
          override: true,
          overrideReason: 'Emergency: the patient is in pain',
        })

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(gateByPlan).toHaveBeenCalledWith(
          expect.objectContaining({
            isAdmin: true,
            override: true,
            overrideReason: 'Emergency: the patient is in pain',
            action: 'plan_item:completed',
          }),
          plan.id
        )
      })

      it('a refusal of the gate is a 402 and the plan is left exactly as it was', async () => {
        const patientId = await newPatient('gate-refused')
        const { plan, first, second } = await makePlan(patientId)
        const block = {
          error: 'Estimate INV-IT-1 is unpaid (GH₵730.00 outstanding).',
          reason: 'unfunded' as const,
          invoiceNumber: 'INV-IT-1',
          balance: 73000,
          overridable: true as const,
        }
        vi.mocked(gateByPlan).mockResolvedValueOnce({ blocked: true, status: 402, body: block })

        const loaded = await loadedItems(doctorCookie, plan.id)

        const res = await patchPlan(doctorCookie, plan.id, {
          items: asLoaded(loaded, {
            [first.id]: { status: 'completed' },
            [second.id]: { status: 'cancelled' },
          }),
        })

        expect(res.status).toBe(402)
        expect(res.json).toEqual(block)
        expect((await itemsOf(plan.id)).map((i) => [i.id, i.status])).toEqual([
          [first.id, 'pending'],
          [second.id, 'pending'],
        ])
      })

      it('a change to pending or cancelled is not gated', async () => {
        const patientId = await newPatient('gate-free')
        const { plan, first, second } = await makePlan(patientId)
        const loaded = await loadedItems(doctorCookie, plan.id)

        const res = await patchPlan(doctorCookie, plan.id, {
          items: asLoaded(loaded, {
            [first.id]: { status: 'cancelled' },
            [second.id]: { status: 'pending' },
          }),
        })

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(gateByPlan).not.toHaveBeenCalled()
      })
    })

    describe('a NEW item with a delivery status is gated like an edit to one (fix round 2, F-1)', () => {
      const block = {
        error: 'Estimate INV-IT-2 is unpaid (GH₵730.00 outstanding).',
        reason: 'unfunded' as const,
        invoiceNumber: 'INV-IT-2',
        balance: 73000,
        overridable: true as const,
      }

      it('a refusal of the gate for a new completed item is a 402 and NOTHING changes: no insert, no edit, no delete', async () => {
        const patientId = await newPatient('fresh-refused')
        const { plan, first } = await makePlan(patientId)
        const before = await itemsOf(plan.id)
        const planBefore = await planRow(plan.id)
        vi.mocked(gateByPlan).mockResolvedValueOnce({ blocked: true, status: 402, body: block })
        const loaded = await loadedItems(doctorCookie, plan.id)

        // One item edited, the other left out (it would be deleted), one new item that arrives completed.
        const res = await patchPlan(doctorCookie, plan.id, {
          items: [
            ...asLoaded([loaded[0]], { [first.id]: { notes: 'changed' } }),
            { serviceId: filling.serviceId, status: 'completed' },
          ],
        })

        expect(res.status, JSON.stringify(res.json)).toBe(402)
        expect(res.json).toEqual(block)
        expect(gateByPlan).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: doctorUser,
            isAdmin: false,
            action: 'plan_item:completed',
            entityId: plan.id,
          }),
          plan.id
        )
        const after = await itemsOf(plan.id)
        expect(after).toEqual(before)
        expect(after).toHaveLength(2)
        expect((await planRow(plan.id)).totalEstimated).toBe(planBefore.totalEstimated)
      })

      it('a new scheduled item goes through the gate with the plan as the entity and is stored scheduled', async () => {
        const patientId = await newPatient('fresh-scheduled')
        const { plan } = await makePlan(patientId)
        const loaded = await loadedItems(doctorCookie, plan.id)

        const res = await patchPlan(doctorCookie, plan.id, {
          items: [...asLoaded(loaded), { serviceId: extraction.serviceId, status: 'scheduled' }],
        })

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(gateByPlan).toHaveBeenCalledTimes(1)
        expect(gateByPlan).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'plan_item:scheduled', entityId: plan.id }),
          plan.id
        )
        const items = await itemsOf(plan.id)
        expect(items).toHaveLength(3)
        expect(items[2].status).toBe('scheduled')
      })

      it('a new pending item is not gated and is stored as before', async () => {
        const patientId = await newPatient('fresh-pending')
        const { plan } = await makePlan(patientId)
        const loaded = await loadedItems(doctorCookie, plan.id)

        const res = await patchPlan(doctorCookie, plan.id, {
          items: [...asLoaded(loaded), { serviceId: extraction.serviceId }],
        })

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect(gateByPlan).not.toHaveBeenCalled()
        const items = await itemsOf(plan.id)
        expect(items).toHaveLength(3)
        expect(items[2].status).toBe('pending')
      })
    })

    describe('the item route finds the item through its plan (fix round 2, F-2)', () => {
      const itemRoute = (cookie: string, itemId: string, body: unknown) =>
        callAs(app, 'portal', cookie, 'PATCH', `/api/treatment-plans/items/${itemId}`, body)

      const archive = (patientId: string) =>
        db.update(patients).set({ archived: true }).where(eq(patients.id, patientId))

      /** What the audit rows that say "an item's status changed" hold (the `changes` of each), oldest first. */
      async function statusRowsOf(planId: string) {
        const rows = await db
          .select()
          .from(auditLogs)
          .where(and(eq(auditLogs.entityId, planId), eq(auditLogs.module, 'medical_records')))
          .orderBy(auditLogs.createdAt)
        return rows
          .map((r) => r.changes as Record<string, unknown> | null)
          .filter((changes) => changes && 'itemId' in changes)
      }

      it('an archived patient’s item is the 404 of a missing item to a doctor: nothing is written, the gate is not asked, no audit row', async () => {
        const patientId = await newPatient('archived-item')
        const { plan, first } = await makePlan(patientId)
        await archive(patientId)
        const before = await itemsOf(plan.id)

        for (const status of ['completed', 'cancelled']) {
          const res = await itemRoute(doctorCookie, first.id, { status })
          expect(res.status, JSON.stringify(res.json)).toBe(404)
          expect(res.json).toEqual({ error: 'Item not found' })
        }

        expect(gateByPlan).not.toHaveBeenCalled()
        expect(await itemsOf(plan.id)).toEqual(before)
        expect(await statusRowsOf(plan.id)).toEqual([])
      })

      it('a missing id answers the very same 404', async () => {
        const hidden = await newPatient('archived-item-same')
        const { first } = await makePlan(hidden)
        await archive(hidden)

        const archivedAnswer = await itemRoute(doctorCookie, first.id, { status: 'completed' })
        const missingAnswer = await itemRoute(doctorCookie, randomUUID(), { status: 'completed' })

        expect(missingAnswer.status).toBe(archivedAnswer.status)
        expect(missingAnswer.json).toEqual(archivedAnswer.json)
      })

      it('the Administrator still changes an archived patient’s item, and ONE audit row names the plan', async () => {
        const patientId = await newPatient('archived-item-admin')
        const { plan, first } = await makePlan(patientId)
        await archive(patientId)

        const res = await itemRoute(adminCookie, first.id, { status: 'scheduled' })

        expect(res.status, JSON.stringify(res.json)).toBe(200)
        expect((await itemsOf(plan.id))[0].status).toBe('scheduled')
        expect(await statusRowsOf(plan.id)).toEqual([
          { itemId: first.id, status: { from: 'pending', to: 'scheduled' } },
        ])
      })

      it('a visible patient’s item is changed as before; one audit row, and none for a status it already has', async () => {
        const patientId = await newPatient('visible-item')
        const { plan, first } = await makePlan(patientId)

        const changed = await itemRoute(doctorCookie, first.id, { status: 'cancelled' })
        const again = await itemRoute(doctorCookie, first.id, { status: 'cancelled' })

        expect(changed.status, JSON.stringify(changed.json)).toBe(200)
        expect(again.status, JSON.stringify(again.json)).toBe(200)
        expect((await itemsOf(plan.id))[0].status).toBe('cancelled')
        expect(await statusRowsOf(plan.id)).toEqual([
          { itemId: first.id, status: { from: 'pending', to: 'cancelled' } },
        ])
      })
    })

    it('the replace is ONE transaction: an insert that fails undoes the update and the delete before it', async () => {
      const patientId = await newPatient('atomic')
      const { plan, first, second } = await makePlan(patientId)

      // The first item changes in place, the second is left out (deleted), and the new item's cost does not
      // fit the integer column, so its INSERT fails after the other two writes.
      const loaded = await loadedItems(doctorCookie, plan.id)

      const res = await patchPlan(doctorCookie, plan.id, {
        items: [
          ...asLoaded([loaded[0]], { [first.id]: { status: 'cancelled' } }),
          { procedureName: 'Impossible', estimatedCost: 3_000_000_000 },
        ],
      })

      expect(res.status).toBeGreaterThanOrEqual(400)
      const after = await itemsOf(plan.id)
      expect(after.map((i) => [i.id, i.status, i.estimatedCost])).toEqual([
        [first.id, 'pending', FILLING_QUOTED],
        [second.id, 'pending', EXTRACTION_QUOTED],
      ])
      expect((await planRow(plan.id)).totalEstimated).toBe(73000)
    })
  }
)
