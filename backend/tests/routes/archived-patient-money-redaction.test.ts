/**
 * Task 8.20-B2b, review item M-2 of B1 — the MONEY reads show a non-administrator the name of an archived
 * patient and nothing else (DB-free).
 *
 * The owner's rule (2026-11-23): an archived patient is visible only to an Administrator. Ruling 3 keeps money
 * rows with the patient's NAME (the till and the ledger must reconcile), so the payments table, an invoice, a
 * plan and the outstanding list still list an archived patient's rows. But `GET /api/payments` and
 * `GET /api/invoices/:id` sent the WHOLE patient row with each (phone, date of birth, address, guardian and the
 * `archived`, `archivedAt`, `archivedBy` flags), and the invoice list, the outstanding list and the plan lists
 * sent the phone and the guardian: so a receptionist read the very record the 404 hides, and learned that it
 * was archived. Every such read now cuts an archived patient down to `{ id, name, patientId }` for anyone but an
 * Administrator (`redactArchivedPatient`, lib/patient-visibility.ts).
 *
 * A read that nests only some columns of the patient asks for `archived` as well, to tell an archived patient
 * from an active one; the flag is the one extra column and an ACTIVE patient comes back as it always did.
 *
 * Consumers read first (portal, reports and patient app): the payments, ledger, refunds and plan screens read
 * only `patient.id`, `.name` and `.patientId` of these rows, and the overdue cards read `.isChild`,
 * `.guardianName`, `.guardianPhone` and `.phone` for the "Send reminder" preview, which is not offered for an
 * archived patient to a non-administrator (the card itself leaves archived plans out, Task 8.20-B2a).
 *
 * Here the database is a stand-in (tests/routes/_archived-recording-db.ts): the reads answer rows a test puts
 * there, so each answer is read exactly.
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
  isSelfHealEnabled: () => false,
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => fakeDb()) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
  getHubtelCredentials: vi.fn(async () => null),
}))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { clinicLedgerApp } from '../../src/routes/clinic-ledger'
import { invoicesApp } from '../../src/routes/invoices'
import { paymentPlansApp } from '../../src/routes/payment-plans'
import { paymentsApp } from '../../src/routes/payments'
import { fakeDb, optionsOf, resetSeen, seen } from './_archived-recording-db'

const app = new Hono<HonoEnv>()
  .route('/api/payments', paymentsApp)
  .route('/api/invoices', invoicesApp)
  .route('/api/clinic-ledger', clinicLedgerApp)
  .route('/api/payment-plans', paymentPlansApp)

const PLAN_ID = '22222222-2222-4222-8222-222222222222'

type Role = 'admin' | 'receptionist' | 'doctor'
const NON_ADMINS: Role[] = ['receptionist', 'doctor']

function signInAs(role: Role) {
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: `u-${role}`,
    email: `${role}@deneldental.com`,
    name: role,
    role: null,
    roleId: role,
  } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
}

beforeEach(() => resetSeen())
afterEach(() => vi.clearAllMocks())

/** A whole `patients` row as `select().from(patients)` sends it: every column, `archived` flags included. */
const wholeRow = (id: string, name: string, archived: boolean) => ({
  id,
  name,
  patientId: `#FDM${id.toUpperCase()}`,
  phone: '0244000111',
  email: `${id}@example.test`,
  dob: '1990-05-05T00:00:00.000Z',
  gender: 'female',
  address: '12 Palm Street, Accra',
  isChild: true,
  guardianName: 'Efua Sackey',
  guardianPhone: '0244000222',
  insuranceProvider: 'Acme',
  archived,
  archivedAt: archived ? '2026-11-01T10:00:00.000Z' : null,
  archivedBy: archived ? 'admin-1' : null,
})

/** The columns a read that nests only some of a patient's columns asks for, with the flag. */
const someColumns = (id: string, name: string, archived: boolean) => ({
  id,
  name,
  patientId: `#FDM${id.toUpperCase()}`,
  phone: '0244000111',
  isChild: true,
  guardianName: 'Efua Sackey',
  guardianPhone: '0244000222',
  archived,
})

const ARCHIVED = 'pid-a1'
const ACTIVE = 'pid-b2'
const SHOWN = { id: ARCHIVED, name: 'Sarah Sackey', patientId: `#FDM${ARCHIVED.toUpperCase()}` }

type Json = Record<string, unknown>
const get = async (path: string) => {
  const res = await app.request(path)
  expect(res.status, path).toBe(200)
  return (await res.json()) as { data: unknown }
}

/** Every patient of the rows an answer holds, in order: `rows[n].patient`. */
const patientsOf = (data: unknown) =>
  (data as Array<{ patient: Json | null }>).map((r) => r.patient)

/** What each nested read must satisfy: the archived patient is `SHOWN` to a non-administrator, whole to the Administrator. */
function expectRedacted(
  patients: Array<Json | null>,
  role: Role,
  active: Json,
  archivedWhole: Json
) {
  expect(patients[1], `${role}: the active patient is untouched`).toEqual(active)
  if (role === 'admin') {
    expect(patients[0], 'admin: the archived patient is whole').toEqual(archivedWhole)
    return
  }
  expect(patients[0], `${role}: the archived patient is cut down`).toEqual(SHOWN)
  expect(Object.keys(patients[0] as Json).sort()).toEqual(['id', 'name', 'patientId'])
  expect(JSON.stringify(patients[0])).not.toMatch(/archiv|0244000111|0244000222|Palm Street|Efua/i)
}

describe('GET /api/payments: the payments table', () => {
  const rows = () => [
    {
      payment: { id: 'pay-1', amount: 5000, status: 'posted', patientId: ARCHIVED },
      patient: wholeRow(ARCHIVED, 'Sarah Sackey', true),
      paymentPlan: null,
    },
    {
      payment: { id: 'pay-2', amount: 7000, status: 'posted', patientId: ACTIVE },
      patient: wholeRow(ACTIVE, 'Ama Mensah', false),
      paymentPlan: null,
    },
  ]

  it.each([
    'admin',
    ...NON_ADMINS,
  ] as const)('sends the %s the archived patient as it may read it, and lists every payment', async (role) => {
    signInAs(role)
    // The list and then its total are both reads of `payments`.
    seen.queues['select:payments'] = [rows(), [{ total: 2 }]]

    const { data } = await get('/api/payments')

    const listed = data as Array<{ id: string; patient: Json }>
    // Every payment is still listed with its patient's name: the till and the ledger reconcile.
    expect(listed.map((p) => p.id)).toEqual(['pay-1', 'pay-2'])
    expect(listed.map((p) => p.patient.name)).toEqual(['Sarah Sackey', 'Ama Mensah'])
    expectRedacted(
      patientsOf(data),
      role,
      wholeRow(ACTIVE, 'Ama Mensah', false),
      wholeRow(ARCHIVED, 'Sarah Sackey', true)
    )
  })
})

describe('GET /api/invoices/:id: one invoice', () => {
  it.each([
    'admin',
    ...NON_ADMINS,
  ] as const)('sends the %s an archived patient on the invoice as it may read it', async (role) => {
    signInAs(role)
    seen.answers['query:invoices.findFirst'] = {
      id: 'inv-1',
      invoiceNumber: 'INV-1',
      patient: wholeRow(ARCHIVED, 'Sarah Sackey', true),
      plan: null,
      payments: [],
      lines: [],
    }

    const res = await app.request('/api/invoices/inv-1')
    const { data } = (await res.json()) as { data: { invoiceNumber: string; patient: Json } }

    expect(data.invoiceNumber).toBe('INV-1')
    if (role === 'admin') expect(data.patient).toEqual(wholeRow(ARCHIVED, 'Sarah Sackey', true))
    else {
      expect(data.patient).toEqual(SHOWN)
      expect(JSON.stringify(data.patient)).not.toMatch(/archiv|0244000111|Palm Street/i)
    }
  })

  it('leaves an ACTIVE patient’s invoice whole, and an invoice with no patient as it is', async () => {
    signInAs('receptionist')
    seen.answers['query:invoices.findFirst'] = {
      id: 'inv-2',
      patient: wholeRow(ACTIVE, 'Ama Mensah', false),
      plan: null,
      payments: [],
      lines: [],
    }
    const active = (await (await app.request('/api/invoices/inv-2')).json()) as {
      data: { patient: Json }
    }
    expect(active.data.patient).toEqual(wholeRow(ACTIVE, 'Ama Mensah', false))

    seen.answers['query:invoices.findFirst'] = {
      id: 'inv-3',
      patient: null,
      plan: null,
      payments: [],
      lines: [],
    }
    const none = (await (await app.request('/api/invoices/inv-3')).json()) as {
      data: { patient: Json | null }
    }
    expect(none.data.patient).toBeNull()
  })
})

describe('the lists that nest some columns of the patient', () => {
  const nested = (extra: Json = {}) => [
    { id: 'row-1', patient: someColumns(ARCHIVED, 'Sarah Sackey', true), ...extra },
    { id: 'row-2', patient: someColumns(ACTIVE, 'Ama Mensah', false), ...extra },
  ]
  const activeSome = someColumns(ACTIVE, 'Ama Mensah', false)
  const archivedSome = someColumns(ARCHIVED, 'Sarah Sackey', true)

  /** The read asked for the flag, whatever else it asked for (and for no column outside the patient's own). */
  function expectAsksForTheFlag(via: string) {
    const options = optionsOf(via) as { with: { patient: { columns: Record<string, boolean> } } }
    expect(options.with.patient.columns.archived, `${via} asks for archived`).toBe(true)
    // It still asks for the name and the code: the money row names who it was for.
    expect(options.with.patient.columns.id).toBe(true)
    expect(options.with.patient.columns.name).toBe(true)
  }

  it.each([
    'admin',
    ...NON_ADMINS,
  ] as const)('GET /api/invoices (the invoice list) for the %s', async (role) => {
    signInAs(role)
    seen.answers['query:invoices.findMany'] = nested({ plan: null })

    const { data } = await get('/api/invoices')

    expectAsksForTheFlag('query:invoices.findMany')
    expectRedacted(patientsOf(data), role, activeSome, archivedSome)
  })

  it.each([
    'admin',
    ...NON_ADMINS,
  ] as const)('GET /api/clinic-ledger/outstanding (the outstanding list) for the %s', async (role) => {
    signInAs(role)
    seen.answers['query:invoices.findMany'] = nested({ plan: null })

    const { data } = await get('/api/clinic-ledger/outstanding')

    expectAsksForTheFlag('query:invoices.findMany')
    expectRedacted(patientsOf(data), role, activeSome, archivedSome)
  })

  it.each([
    'admin',
    ...NON_ADMINS,
  ] as const)('GET /api/payment-plans (all plans) for the %s', async (role) => {
    signInAs(role)
    seen.answers['query:paymentPlans.findMany'] = nested()

    const { data } = await get('/api/payment-plans')

    expectAsksForTheFlag('query:paymentPlans.findMany')
    expectRedacted(patientsOf(data), role, activeSome, archivedSome)
  })

  it.each([
    ['/api/payment-plans/overdue?status=overdue'],
    ['/api/payment-plans/outstanding'],
  ])('GET %s (the Payments page’s tabs, money history) shows every plan; a non-administrator reads the archived patient’s name only', async (path) => {
    for (const role of ['admin', ...NON_ADMINS] as const) {
      resetSeen()
      signInAs(role)
      const plan = (id: string, patient: Json) => ({
        id,
        invoiceId: null,
        amountPerInstallment: null,
        paymentFrequency: null,
        startDate: new Date('2026-01-01T00:00:00Z'),
        payments: [],
        patient,
      })
      seen.answers['query:paymentPlans.findMany'] = [
        plan('pl-1', archivedSome),
        plan('pl-2', activeSome),
      ]

      const { data } = await get(path)

      expect(
        (data as Array<{ id: string }>).map((p) => p.id),
        `${role} ${path}`
      ).toEqual(['pl-1', 'pl-2'])
      expectAsksForTheFlag('query:paymentPlans.findMany')
      expectRedacted(patientsOf(data), role, activeSome, archivedSome)
    }
  })

  it.each([
    'admin',
    ...NON_ADMINS,
  ] as const)('GET /api/payment-plans/:id (one plan by its own id) for the %s', async (role) => {
    signInAs(role)
    seen.answers['query:paymentPlans.findFirst'] = {
      id: PLAN_ID,
      planNumber: 'PLAN-1',
      patientId: ARCHIVED,
      invoiceId: null,
      totalAmount: 0,
      patient: archivedSome,
    }

    const res = await app.request(`/api/payment-plans/${PLAN_ID}`)
    const { data } = (await res.json()) as { data: { planNumber: string; patient: Json } }

    expect(res.status).toBe(200)
    expectAsksForTheFlag('query:paymentPlans.findFirst')
    expect(data.planNumber).toBe('PLAN-1')
    if (role === 'admin') expect(data.patient).toEqual(archivedSome)
    else expect(data.patient).toEqual(SHOWN)
  })
})
