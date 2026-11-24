/**
 * Task 8.18 (P2-86) — the lab case reads name the patient and vendor columns they carry.
 *
 * `GET /api/labs/cases/expense-ready`, `GET /api/labs/cases/:id` and the list behind `GET /api/labs/cases`
 * loaded the case with `with: { patient: true, vendor: true }`, so every `labs:read` holder (the doctor, the
 * lab technician through the Team app, reception) was sent WHOLE patient rows (date of birth, address,
 * guardian, insurance, the hash of the patient-app password...) and whole vendor rows. They now ask for
 * named columns only: the union of what their screens read.
 *
 *   patient: id, name              (every screen)
 *            phone                 (the case page; the Team app's job page)
 *            doNotContact          (the Team app's job page hides the phone and says "Do not contact")
 *   vendor:  id, name, type        (the case dialog shows "type — name"; the others show the name)
 *
 * The lab case's own columns are not narrowed. DB-free: `getDb` hands back a stand-in that records the
 * options each read was given, so the test looks at WHAT WAS ASKED (the columns), as the patient-app tests do;
 * `integration/labs-case-reads-columns.test.ts` runs the same reads against the real database.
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
vi.mock('../../src/lib/lab-cost-accrual', () => ({
  bookLabCaseCost: vi.fn(),
  clearLabCaseExpense: vi.fn(),
  reverseLabCaseCost: vi.fn(),
  syncLabCaseCostAfterEdit: vi.fn(),
}))

import { getDb } from '../../src/db'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { LAB_CASE_PATIENT_COLUMNS, LAB_CASE_VENDOR_COLUMNS, labsApp } from '../../src/routes/labs'

// ── Fake DB ───────────────────────────────────────────────────────────────────

type ReadOptions = {
  with?: { patient?: unknown; vendor?: unknown }
  [key: string]: unknown
}

/** The options every `labCases` relational read was given, in order. */
const asked: Array<{ read: 'findMany' | 'findFirst'; options: ReadOptions }> = []

/** A row as a driver would hand it back: the case, plus the relations it was asked to load. */
const CASE_ROW = {
  id: 'case-1',
  caseNumber: 'LC-000001',
  serviceName: 'Crown',
  status: 'sent',
  patientId: 'p-1',
  vendorId: 'v-1',
  patient: { id: 'p-1', name: 'Ama Mensah', phone: '0244000000', doNotContact: false },
  vendor: { id: 'v-1', name: 'Lab Ltd', type: 'external' },
}

/** A promise of the rows that also answers whatever the route chains onto `select(...)`. */
function rowsChain(rows: unknown[]) {
  const chain: Promise<unknown[]> & Record<string, unknown> = Object.assign(
    Promise.resolve(rows),
    {} as Record<string, unknown>
  )
  for (const method of ['from', 'where', 'orderBy', 'limit', 'offset']) chain[method] = () => chain
  return chain
}

function fakeDb() {
  return {
    query: {
      labCases: {
        findMany: vi.fn(async (options: ReadOptions) => {
          asked.push({ read: 'findMany', options })
          return [CASE_ROW]
        }),
        findFirst: vi.fn(async (options: ReadOptions) => {
          asked.push({ read: 'findFirst', options })
          return CASE_ROW
        }),
      },
    },
    // The list's total, its internal-vendor filter and the case's photos.
    select: vi.fn(() => rowsChain([{ n: 1, id: 'v-internal' }])),
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/labs', labsApp)
  return app
}

/** The patient and vendor relations the single read of this request asked for. */
async function relationsOf(path: string, headers: Record<string, string> = {}) {
  const res = await buildApp().request(`/api/labs${path}`, { headers })
  expect(res.status, path).toBe(200)
  expect(asked, path).toHaveLength(1)
  return { relations: asked[0].options.with, answer: (await res.json()) as { data: unknown } }
}

/** Every key a patient row has that a lab screen must never be sent (nobody reads them there). */
const PATIENT_KEYS_NOT_SENT = [
  'email',
  'dob',
  'gender',
  'address',
  'occupation',
  'profileImage',
  'patientId',
  'category',
  'isChild',
  'guardianName',
  'guardianPhone',
  'guardianEmail',
  'guardianAddress',
  'guardianOccupation',
  'insuranceProvider',
  'insurancePolicyNumber',
  'emergencyContactName',
  'emergencyContactPhone',
  'nationality',
  'howDidYouHear',
  'pwaAccessEnabled',
  'pwaPasswordHash',
  'clinicId',
  'archived',
  'createdAt',
  'updatedAt',
]
const VENDOR_KEYS_NOT_SENT = [
  'contactEmail',
  'contactPhone',
  'address',
  'notes',
  'active',
  'createdAt',
  'updatedAt',
]

beforeEach(() => {
  vi.mocked(getCurrentUser).mockResolvedValue({ id: 'user-1' } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
  vi.mocked(getDb).mockImplementation(() => fakeDb() as never)
})
afterEach(() => {
  vi.clearAllMocks()
  asked.length = 0
})

// ── The allowed columns ───────────────────────────────────────────────────────

describe('the columns a lab case read may carry', () => {
  it('are exactly what the screens read, and nothing else', () => {
    expect(Object.keys(LAB_CASE_PATIENT_COLUMNS).sort()).toEqual([
      'doNotContact',
      'id',
      'name',
      'phone',
    ])
    expect(Object.keys(LAB_CASE_VENDOR_COLUMNS).sort()).toEqual(['id', 'name', 'type'])
    for (const value of [
      ...Object.values(LAB_CASE_PATIENT_COLUMNS),
      ...Object.values(LAB_CASE_VENDOR_COLUMNS),
    ]) {
      expect(value).toBe(true)
    }
  })

  it('leave out everything about a patient or a vendor that no lab screen shows', () => {
    for (const key of PATIENT_KEYS_NOT_SENT) {
      expect(LAB_CASE_PATIENT_COLUMNS, `patient.${key}`).not.toHaveProperty(key)
    }
    for (const key of VENDOR_KEYS_NOT_SENT) {
      expect(LAB_CASE_VENDOR_COLUMNS, `vendor.${key}`).not.toHaveProperty(key)
    }
  })
})

// ── The three reads ───────────────────────────────────────────────────────────

/**
 * `GET /cases/expense-ready` (the daily report's "Lab bills to pay") keeps every case, archived patient or not,
 * so it also asks for the patient's `archived` flag, to answer `patient: null` for an archived patient to anyone
 * but an Administrator (Task 8.20-B2b). It asks for the flag and never sends it: the answer test below, and
 * tests/routes/archived-patient-other-lists.test.ts, hold that.
 */
const EXPENSE_READY_PATIENT_COLUMNS = { ...LAB_CASE_PATIENT_COLUMNS, archived: true }

describe.each([
  [
    'GET /api/labs/cases/expense-ready',
    '/cases/expense-ready',
    'findMany',
    EXPENSE_READY_PATIENT_COLUMNS,
  ],
  ['GET /api/labs/cases/:id', '/cases/case-1', 'findFirst', LAB_CASE_PATIENT_COLUMNS],
  ['GET /api/labs/cases (the list)', '/cases', 'findMany', LAB_CASE_PATIENT_COLUMNS],
] as const)('%s', (_name, path, read, patientColumns) => {
  it('asks for named patient and vendor columns, never the whole rows', async () => {
    const { relations } = await relationsOf(path)

    expect(asked[0].read).toBe(read)
    expect(relations?.patient).toEqual({ columns: patientColumns })
    expect(relations?.vendor).toEqual({ columns: LAB_CASE_VENDOR_COLUMNS })
    // `true` (the whole row) is what these reads used to ask for.
    expect(relations?.patient).not.toBe(true)
    expect(relations?.vendor).not.toBe(true)
  })

  it('never asks for a patient or vendor column that is not on the list', async () => {
    const { relations } = await relationsOf(path)

    const patientAsked = Object.keys(
      (relations?.patient as { columns: Record<string, boolean> }).columns
    )
    const vendorAsked = Object.keys(
      (relations?.vendor as { columns: Record<string, boolean> }).columns
    )
    // The one column outside the screens' list is `archived`, and only on expense-ready.
    const allowedExtra = Object.keys(patientColumns).filter((k) => !(k in LAB_CASE_PATIENT_COLUMNS))
    expect(
      patientAsked.filter((k) => PATIENT_KEYS_NOT_SENT.includes(k) && !allowedExtra.includes(k))
    ).toEqual([])
    expect(allowedExtra).toEqual(
      read === 'findMany' && path.includes('expense-ready') ? ['archived'] : []
    )
    expect(vendorAsked.filter((k) => VENDOR_KEYS_NOT_SENT.includes(k))).toEqual([])
  })

  it('answers the case as the screens read it: the case itself, the patient and the vendor', async () => {
    const { answer } = await relationsOf(path)

    const row = Array.isArray(answer.data)
      ? (answer.data as Array<Record<string, unknown>>)[0]
      : (answer.data as Record<string, unknown>)
    expect(row).toMatchObject({ id: 'case-1', caseNumber: 'LC-000001', serviceName: 'Crown' })
    expect(row.patient).toEqual({
      id: 'p-1',
      name: 'Ama Mensah',
      phone: '0244000000',
      doNotContact: false,
    })
    expect(row.vendor).toEqual({ id: 'v-1', name: 'Lab Ltd', type: 'external' })
  })
})

describe('the Team app’s list (X-App-Id: pwa)', () => {
  it('is narrowed the same way: only in-house cases, with the same named columns', async () => {
    const { relations } = await relationsOf('/cases', { 'X-App-Id': 'pwa' })

    expect(relations?.patient).toEqual({ columns: LAB_CASE_PATIENT_COLUMNS })
    expect(relations?.vendor).toEqual({ columns: LAB_CASE_VENDOR_COLUMNS })
  })
})

describe('permissions are untouched', () => {
  it('a caller without labs:read gets 403 and no case is read', async () => {
    vi.mocked(checkPermission).mockResolvedValue(false)

    for (const path of ['/cases', '/cases/case-1', '/cases/expense-ready']) {
      const res = await buildApp().request(`/api/labs${path}`)
      expect(res.status, path).toBe(403)
    }
    expect(asked).toEqual([])
  })
})
