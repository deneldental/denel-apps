/**
 * Task 8.18 (P2-86) — the lab case reads send named patient and vendor columns, on the real database.
 *
 * `routes/labs.ts` loads a lab case for three reads (`GET /cases`, `GET /cases/expense-ready`,
 * `GET /cases/:id`). They used to ask for the whole patient and vendor rows, so a lab technician or a
 * doctor (every `labs:read` holder) was sent a patient's date of birth, address, guardian, insurance and the
 * hash of the patient-app password. `tests/routes/labs-case-reads-named-columns.test.ts` pins what is ASKED
 * (DB-free); this file runs the real routes against the real driver and looks at what is SENT, with a
 * patient and a vendor that have every sensitive column filled in.
 *
 * Each test runs in a `withRollback` sandbox and the routes are handed the sandbox (the `getDb` stand-in
 * below): nothing is committed. The senders are mocked.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/labs-case-reads-columns.test.ts
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// The routes call `getDb(...)` themselves: while a test is inside its sandbox, hand them the transaction.
const sandbox = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: (url: string) => (sandbox.db as DB | null) ?? actual.getDb(url) }
})
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { eq } from 'drizzle-orm'
import { labVendors, patients } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { labsApp } from '../../src/routes/labs'
import { anyUserId } from './_fixtures'
import { makeLabCase, withPostingRollback } from './_lab-ledger'
import { noDb } from './_setup'

const SECRET_HASH = `hash-${randomUUID()}`
const HIDDEN = {
  patientAddress: `1 Hidden Road ${randomUUID().slice(0, 8)}`,
  guardian: `Guardian ${randomUUID().slice(0, 8)}`,
  policy: `POLICY-${randomUUID().slice(0, 8)}`,
  vendorEmail: `${randomUUID().slice(0, 8)}@vendor.test`,
  vendorNote: `vendor note ${randomUUID().slice(0, 8)}`,
}

type Related = Record<string, unknown> | null

/** Call a lab route and read the answer's JSON. */
async function get(path: string) {
  const app = new Hono<HonoEnv>()
  app.route('/api/labs', labsApp)
  const res = await app.request(`/api/labs${path}`)
  const text = await res.text()
  return { status: res.status, text, json: JSON.parse(text) as { data: unknown } }
}

/** A case whose patient and vendor have every sensitive column filled in. */
async function fullCase(tx: DB) {
  const [patient] = await tx
    .insert(patients)
    .values({
      name: 'IT Full Patient',
      dob: new Date('1990-01-01'),
      gender: 'female',
      email: 'full.patient@example.test',
      phone: '0244000111',
      doNotContact: true,
      address: HIDDEN.patientAddress,
      guardianName: HIDDEN.guardian,
      guardianPhone: '0200000222',
      insurancePolicyNumber: HIDDEN.policy,
      pwaAccessEnabled: true,
      pwaPasswordHash: SECRET_HASH,
    })
    .returning()
  const lab = await makeLabCase(tx, { patientId: patient.id })
  await tx
    .update(labVendors)
    .set({ contactEmail: HIDDEN.vendorEmail, contactPhone: '0302000333', notes: HIDDEN.vendorNote })
    .where(eq(labVendors.id, lab.vendorId))
  return { patient, lab }
}

/** Run a test in the sandbox as a signed-in caller who may read labs. */
async function inSandbox(fn: (tx: DB) => Promise<void>): Promise<void> {
  await withPostingRollback(async (tx) => {
    sandbox.db = tx
    try {
      vi.mocked(getCurrentUser).mockResolvedValue({
        id: await anyUserId(tx),
        email: 'tech@denel.test',
        name: 'Lab Tech',
        role: 'user',
        roleId: 'lab_technician',
      } as never)
      vi.mocked(checkPermission).mockResolvedValue(true)
      await fn(tx)
    } finally {
      sandbox.db = null
    }
  })
}

const keys = (value: unknown) => Object.keys(value as object).sort()

/** The patient and vendor are the named columns, and nothing the patient or the vendor keeps is in the text. */
function expectNamedColumnsOnly(row: { patient: Related; vendor: Related }, text: string) {
  expect(keys(row.patient)).toEqual(['doNotContact', 'id', 'name', 'phone'])
  expect(row.patient).toMatchObject({
    name: 'IT Full Patient',
    phone: '0244000111',
    doNotContact: true,
  })
  expect(keys(row.vendor)).toEqual(['id', 'name', 'type'])
  expect(row.vendor).toMatchObject({ type: 'external' })
  for (const secret of [SECRET_HASH, ...Object.values(HIDDEN), 'full.patient@example.test']) {
    expect(text, secret).not.toContain(secret)
  }
  for (const key of [
    'pwaPasswordHash',
    'dob',
    'guardianName',
    'insurancePolicyNumber',
    'contactEmail',
  ]) {
    expect(text, key).not.toContain(`"${key}"`)
  }
}

describe.skipIf(noDb)('lab case reads send named columns (real database)', () => {
  afterEach(() => {
    sandbox.db = null
    vi.clearAllMocks()
  })

  it('GET /cases/:id', async () => {
    await inSandbox(async (tx) => {
      const { lab } = await fullCase(tx)

      const { status, text, json } = await get(`/cases/${lab.id}`)

      expect(status).toBe(200)
      const row = json.data as { id: string; patient: Related; vendor: Related; photos: unknown[] }
      expect(row.id).toBe(lab.id)
      expect(Array.isArray(row.photos)).toBe(true)
      // The case's own columns are not narrowed.
      expect(row).toMatchObject({
        caseNumber: lab.caseNumber,
        serviceName: 'IT Crown',
        patientId: lab.patientId,
      })
      expectNamedColumnsOnly(row as never, text)
    })
  })

  it('GET /cases/expense-ready', async () => {
    await inSandbox(async (tx) => {
      const { lab } = await fullCase(tx)

      const { status, json } = await get('/cases/expense-ready')

      expect(status).toBe(200)
      const rows = json.data as Array<{ id: string; patient: Related; vendor: Related }>
      const row = rows.find((r) => r.id === lab.id)
      expect(row, 'the new case is a bill still to pay').toBeDefined()
      // Whatever else the walk database holds, no row of the list carries more than the named columns.
      for (const r of rows) {
        if (r.patient)
          expect(
            keys(r.patient).every((k) => ['doNotContact', 'id', 'name', 'phone'].includes(k))
          ).toBe(true)
        if (r.vendor)
          expect(keys(r.vendor).every((k) => ['id', 'name', 'type'].includes(k))).toBe(true)
      }
      expectNamedColumnsOnly(row as never, JSON.stringify(rows.filter((r) => r.id === lab.id)))
    })
  })

  it('GET /cases (the list)', async () => {
    await inSandbox(async (tx) => {
      const { lab } = await fullCase(tx)

      // Newest first, so the new case is on the first page.
      const { status, json } = await get('/cases?limit=50')

      expect(status).toBe(200)
      const rows = json.data as Array<{ id: string; patient: Related; vendor: Related }>
      const row = rows.find((r) => r.id === lab.id)
      expect(row, 'the new case is on the first page').toBeDefined()
      expectNamedColumnsOnly(row as never, JSON.stringify(rows.filter((r) => r.id === lab.id)))
    })
  })

  it('a case with no patient (an external case) still reads, with a null patient', async () => {
    await inSandbox(async (tx) => {
      const lab = await makeLabCase(tx, { patientId: null, domain: 'external' })

      const { status, json } = await get(`/cases/${lab.id}`)

      expect(status).toBe(200)
      expect((json.data as { patient: Related }).patient).toBeNull()
    })
  })
})
