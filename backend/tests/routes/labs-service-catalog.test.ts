/**
 * Task 8.4 (P2-19) — a lab case starts at the clinic's price, not at what the lab charges the clinic.
 *
 * The vendor offering's "Price to patient" (`lab_services.clinicPrice`, per unit) is the one place a
 * lab price lives. The case form reads it from `GET /api/labs/service-catalog` (which left it out, so the
 * form always started at the lab's cost), and `POST /api/labs/cases` starts an INTERNAL case at it when
 * the request carries no charge. An external case's charge stays the lab cost, and a charge that is
 * sent is kept as sent. No database: `getDb` hands back a stand-in, and the numbering and billing
 * helpers are mocked so the tests look only at the price the route works out.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/lab-case-service', () => ({ insertLabCase: vi.fn() }))
vi.mock('../../src/lib/lab-case-billing', () => ({
  createInternalLabInvoice: vi.fn(),
  createExternalLabInvoice: vi.fn(),
}))
// Booking the lab's cost needs a real database (Task 8.7, labs-cost-accrual-routes.test.ts); here the
// tests look only at the price the route works out, so the booking is a stand-in that books nothing.
vi.mock('../../src/lib/lab-cost-accrual', () => ({
  bookLabCaseCost: vi.fn(async () => ({ posted: false, reason: 'no_cost' })),
  clearLabCaseExpense: vi.fn(),
  reverseLabCaseCost: vi.fn(),
  syncLabCaseCostAfterEdit: vi.fn(async () => ({ action: 'none' })),
}))
vi.mock('../../src/lib/settings-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/settings-store')>()),
  getDefaultLabTurnaroundDays: vi.fn().mockResolvedValue(7),
}))

import { getDb } from '../../src/db'
import { createExternalLabInvoice, createInternalLabInvoice } from '../../src/lib/lab-case-billing'
import { insertLabCase } from '../../src/lib/lab-case-service'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { labsApp } from '../../src/routes/labs'

const mockGetDb = vi.mocked(getDb)
const mockInsertLabCase = vi.mocked(insertLabCase)
const mockInternalInvoice = vi.mocked(createInternalLabInvoice)
const mockExternalInvoice = vi.mocked(createExternalLabInvoice)

function buildApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/labs', labsApp)
  return app
}

// ── GET /service-catalog ──────────────────────────────────────────────────────

/** One base service offered by two vendors: one sets a price to the patient, the other does not. */
function catalogDb() {
  const offering = (over: Record<string, unknown>) => ({
    id: 'off-x',
    regularCost: 40000,
    clinicPrice: null,
    regularTurnaroundDays: 5,
    vendor: { id: 'v-x', name: 'Vendor', type: 'external', active: true },
    expressOptions: [],
    ...over,
  })
  return {
    query: {
      labBaseServices: {
        findMany: async () => [
          {
            id: 'base-1',
            name: 'Crown',
            unitType: 'per_tooth',
            scope: null,
            standardTurnaroundDays: 7,
            category: null,
            vendorOfferings: [
              offering({
                id: 'off-priced',
                clinicPrice: 90000,
                vendor: { id: 'v-1', name: 'Priced Lab', type: 'external', active: true },
              }),
              offering({
                id: 'off-unpriced',
                clinicPrice: null,
                vendor: { id: 'v-2', name: 'Unpriced Lab', type: 'internal', active: true },
              }),
            ],
          },
        ],
      },
    },
  }
}

describe('GET /api/labs/service-catalog', () => {
  beforeEach(() => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'user-1' } as never)
    vi.mocked(checkPermission).mockResolvedValue(true)
  })
  afterEach(() => vi.clearAllMocks())

  it('service-catalog returns clinicPrice for an offering that has one and null otherwise', async () => {
    mockGetDb.mockReturnValue(catalogDb() as never)

    const res = await buildApp().request('/api/labs/service-catalog')

    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: Array<{ offerings: Array<{ serviceId: string; clinicPrice: number | null }> }>
    }
    const offerings = body.data[0].offerings
    expect(offerings.find((o) => o.serviceId === 'off-priced')?.clinicPrice).toBe(90000)
    // `null`, not a missing key: the form tells "no price set" from "price missing from the answer".
    expect(offerings.find((o) => o.serviceId === 'off-unpriced')?.clinicPrice).toBeNull()
  })
})

// ── POST /cases ───────────────────────────────────────────────────────────────

type VendorServiceOver = Partial<{
  clinicPrice: number | null
  regularCost: number
  expressOptions: Array<{ id: string; cost: number; turnaroundDays: number }>
}>

/** The vendor offering the route looks up, and a database that takes the follow-up reminder. */
function caseDb(over: VendorServiceOver = {}) {
  const vendorService = {
    id: 's-1',
    vendorId: 'v-1',
    regularCost: 40000,
    clinicPrice: 90000,
    regularTurnaroundDays: 5,
    vendor: { id: 'v-1', active: true },
    baseService: {
      name: 'Crown',
      unitType: 'per_tooth',
      standardTurnaroundDays: 7,
      scope: { name: 'tooth' },
    },
    expressOptions: [] as Array<{ id: string; cost: number; turnaroundDays: number }>,
    ...over,
  }
  return {
    query: { labServices: { findFirst: async () => vendorService } },
    insert: () => ({ values: async () => undefined }),
  }
}

const TWO_UNITS = [
  { label: 'Tooth 1', cost: 40000 },
  { label: 'Tooth 2', cost: 40000 },
]

function postCase(body: Record<string, unknown>) {
  return buildApp().request('/api/labs/cases', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      vendorId: 'v-1',
      serviceId: 's-1',
      assignedDoctorId: 'doc-1',
      ...body,
    }),
  })
}

const INTERNAL = { domain: 'internal', patientId: 'p-1' }
const EXTERNAL = {
  domain: 'external',
  referringDoctorId: 'sp-1',
  externalPatientName: 'Kofi Outside',
}

/** What the route handed `insertLabCase`: the stored cost and the charge. */
function stored() {
  const values = mockInsertLabCase.mock.calls[0]?.[1] as Record<string, unknown>
  return { labCost: values.labCost, patientCharge: values.patientCharge }
}

describe('POST /api/labs/cases — the charge a case starts with', () => {
  beforeEach(() => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'user-1' } as never)
    vi.mocked(checkPermission).mockResolvedValue(true)
    mockInsertLabCase.mockImplementation((async (
      _db: unknown,
      values: Record<string, unknown>
    ) => ({
      id: 'case-1',
      caseNumber: 'LC-000001',
      invoiceId: null,
      expectedReturn: new Date('2026-12-01'),
      ...values,
    })) as never)
    mockInternalInvoice.mockResolvedValue({ invoiceId: 'inv-1', invoiceNumber: 'INV-000001' })
    mockExternalInvoice.mockResolvedValue({ invoiceId: 'inv-2', invoiceNumber: 'INV-000002' })
  })
  afterEach(() => vi.clearAllMocks())

  it('POST /cases with no patientCharge on an internal case defaults to clinicPrice × units', async () => {
    mockGetDb.mockReturnValue(caseDb() as never)

    const res = await postCase({ ...INTERNAL, units: TWO_UNITS })

    expect(res.status).toBe(200)
    // GH₵900.00 per unit × 2 units; the lab charges the clinic GH₵400.00 per unit.
    expect(stored()).toEqual({ labCost: 80000, patientCharge: 180000 })
    // The invoice is raised at that charge, and carries the lab cost for the margin.
    expect(mockInternalInvoice).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ patientCharge: 180000, labCost: 80000 })
    )
  })

  it('counts one unit when the request names none', async () => {
    mockGetDb.mockReturnValue(caseDb() as never)

    await postCase({ ...INTERNAL })

    expect(stored()).toEqual({ labCost: 40000, patientCharge: 90000 })
  })

  it('starts at the lab cost when the offering has no clinic price', async () => {
    mockGetDb.mockReturnValue(caseDb({ clinicPrice: null }) as never)

    await postCase({ ...INTERNAL, units: TWO_UNITS })

    expect(stored()).toEqual({ labCost: 80000, patientCharge: 80000 })
  })

  it('keeps a charge that is sent, whatever the clinic price is', async () => {
    mockGetDb.mockReturnValue(caseDb() as never)

    await postCase({ ...INTERNAL, units: TWO_UNITS, patientCharge: 70000 })

    expect(stored().patientCharge).toBe(70000)
  })

  it('adds the express tier’s extra cost per unit to the clinic price', async () => {
    // The express tier costs the clinic GH₵550.00 a unit against GH₵400.00 regular: GH₵150.00 more.
    mockGetDb.mockReturnValue(
      caseDb({ expressOptions: [{ id: 'eo-1', cost: 55000, turnaroundDays: 2 }] }) as never
    )

    await postCase({
      ...INTERNAL,
      expressOptionId: 'eo-1',
      units: [
        { label: 'Tooth 1', cost: 55000 },
        { label: 'Tooth 2', cost: 55000 },
      ],
    })

    // (GH₵900.00 + GH₵150.00) × 2
    expect(stored()).toEqual({ labCost: 110000, patientCharge: 210000 })
  })

  it('leaves an external case at the lab cost: no markup, whatever the clinic price is', async () => {
    mockGetDb.mockReturnValue(caseDb() as never)

    await postCase({ ...EXTERNAL, units: TWO_UNITS, patientCharge: 999999 })

    expect(stored()).toEqual({ labCost: 80000, patientCharge: 80000 })
    expect(mockExternalInvoice).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ patientCharge: 80000, labCost: 80000 })
    )
  })
})
