/**
 * Task 8.18, fix round 1 — the appointment reads send the doctor's name and id, and nothing else of him,
 * on the real database.
 *
 * `GET /api/appointments` and `GET /api/appointments/:id` used to load the whole `specialists` row and the
 * whole `user` row of a doctor's login, so every `appointments:read` holder (the Overview's action items call
 * the list for tomorrow's visits on every receptionist and administrator page load) was sent a specialist's
 * TIN, payout method and bank or mobile-money account details, commission and withholding rates, calendar id
 * and contact details, and the login's e-mail, phone, role and ban state.
 * `tests/routes/appointments-reads-named-columns.test.ts` pins what is ASKED (DB-free); this file runs the
 * real routes against the real driver and looks at what is SENT, for a specialist whose every sensitive
 * column is filled in, a specialist who also has a login, and a doctor row that points at a login directly.
 *
 * Each test runs in a `withRollback` sandbox and the routes are handed the sandbox (the `getDb` stand-in
 * below): nothing is committed.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/appointments-reads-columns.test.ts
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// While a test is inside its sandbox, hand the routes the sandbox's transaction, so they see the rows the
// test inserted and everything is rolled back at the end.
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
vi.mock('../../src/lib/google-calendar', () => ({
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { doctors, specialists, user as userTable } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { appointmentsApp } from '../../src/routes/appointments'
import { anyUserId, makeAppointment, makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

const SECRET = {
  tin: `TIN-${randomUUID().slice(0, 8)}`,
  account: `ACC-${randomUUID().slice(0, 8)}`,
  calendar: `cal-${randomUUID().slice(0, 8)}@group.calendar.test`,
  specialistEmail: `spec-${randomUUID().slice(0, 8)}@doctor.test`,
  loginEmail: `login-${randomUUID().slice(0, 8)}@doctor.test`,
  directEmail: `direct-${randomUUID().slice(0, 8)}@doctor.test`,
  // Unique, so a patient's own number in the answer can never be taken for the doctor's.
  phone: `0301${Math.floor(1_000_000 + Math.random() * 9_000_000)}`,
}
/**
 * The `doctors` row is left as it is (specialty, licence number, bio, contact number: the detail dialog shows
 * the specialty): its own contact number is in the answer, and is not among the secrets.
 */
const DOCTOR_ROW_NUMBER = '0200000123'
const HIDDEN_KEYS = [
  'tin',
  'payoutMethod',
  'payoutAccountDetails',
  'gcalCalendarId',
  'defaultCommissionRate',
  'withholdingTaxRate',
  'contactEmail',
  'contactPhone',
  'registrationNumber',
  'specialistType',
  'emailVerified',
  'banned',
  'roleId',
  'username',
  'mustChangePassword',
  'twoFactorEnabled',
]

type Json = Record<string, unknown>

/** Run `fn` in a sandbox that the routes' `getDb` also sees, as a signed-in receptionist. */
async function inSandbox(fn: (tx: DB) => Promise<void>): Promise<void> {
  await withRollback(async (tx) => {
    sandbox.db = tx
    try {
      vi.mocked(getCurrentUser).mockResolvedValue({
        id: await anyUserId(tx),
        email: 'reception@deneldental.com',
        name: 'Reception',
        role: 'user',
        roleId: 'receptionist',
      } as never)
      vi.mocked(checkPermission).mockResolvedValue(true as never)
      await fn(tx)
    } finally {
      sandbox.db = null
    }
  })
}

async function get(path: string) {
  const app = new Hono<HonoEnv>()
  app.route('/api/appointments', appointmentsApp)
  const res = await app.request(`/api/appointments${path}`)
  const text = await res.text()
  return { status: res.status, text, json: JSON.parse(text) as { data: unknown } }
}

const keys = (value: unknown) => Object.keys(value as object).sort()

/** Three doctors, each with a visit for a patient of its own, every sensitive column filled in. */
async function threeDoctors(tx: DB) {
  /** A specialist with every sensitive column filled in, and the doctor row made from it. */
  const fullSpecialist = async (label: string, userId: string | null) => {
    const [s] = await tx
      .insert(specialists)
      .values({
        name: `IT Reads ${label} ${randomUUID().slice(0, 6)}`,
        userId,
        tin: SECRET.tin,
        payoutMethod: 'bank',
        payoutAccountDetails: { accountNumber: SECRET.account },
        gcalCalendarId: SECRET.calendar,
        contactEmail: SECRET.specialistEmail,
        contactPhone: SECRET.phone,
        defaultCommissionRate: 12,
        withholdingTaxRate: 5,
      })
      .returning()
    const [d] = await tx
      .insert(doctors)
      .values({ specialistId: s.id, specialty: 'Orthodontics', contactNumber: DOCTOR_ROW_NUMBER })
      .returning()
    return { specialist: s, doctorId: d.id }
  }

  // 1. Made by Add specialist, no login (what both of the owner's doctors are).
  const noLogin = await fullSpecialist('no login', null)
  // 2. Made by Add specialist, and the specialist has a login of his own.
  const loginId = randomUUID()
  const loginName = `IT Reads login ${loginId.slice(0, 6)}`
  await tx.insert(userTable).values({
    id: loginId,
    name: loginName,
    email: SECRET.loginEmail,
    phone: SECRET.phone,
    username: `itreads${loginId.slice(0, 8)}`,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  const withLogin = await fullSpecialist('with login', loginId)
  // 3. A doctor row that points at a login directly (the seed's way).
  const directId = randomUUID()
  const directName = `IT Reads direct ${directId.slice(0, 6)}`
  await tx.insert(userTable).values({
    id: directId,
    name: directName,
    email: SECRET.directEmail,
    phone: SECRET.phone,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  const [direct] = await tx
    .insert(doctors)
    .values({ userId: directId, specialty: 'General' })
    .returning()

  const visits: Record<string, { patientId: string; appointmentId: string; doctorId: string }> = {}
  for (const [label, doctorId] of [
    ['noLogin', noLogin.doctorId],
    ['withLogin', withLogin.doctorId],
    ['direct', direct.id],
  ] as const) {
    const patientId = await makePatient(tx, `IT Reads ${label} ${randomUUID().slice(0, 6)}`)
    const appointmentId = await makeAppointment(tx, {
      patientId,
      doctorId,
      status: 'scheduled',
      date: new Date(),
    })
    visits[label] = { patientId, appointmentId, doctorId }
  }
  return { visits, noLogin, loginId, loginName, directId, directName }
}

/** The doctor is `{ the doctors row, user, specialist }` with only the names and ids of the other two. */
function expectNamedOnly(
  who: Awaited<ReturnType<typeof threeDoctors>>,
  doctorOf: (label: 'noLogin' | 'withLogin' | 'direct') => Json,
  text: string,
  where: string
) {
  // 1. The specialist's own name is the doctor's. `user` is built from it: `{ id: null, name }`, no contact details.
  const first = doctorOf('noLogin')
  // The `doctors` row is whole, as it always was.
  expect(first, where).toMatchObject({
    id: who.noLogin.doctorId,
    specialty: 'Orthodontics',
    contactNumber: DOCTOR_ROW_NUMBER,
  })
  expect(first.user, where).toEqual({
    id: null,
    name: `Dr. ${who.noLogin.specialist.name}`,
  })
  expect(first.specialist, where).toEqual({ name: who.noLogin.specialist.name, user: null })

  // 2. The login's id and name come with the specialist's, and are the doctor's.
  const second = doctorOf('withLogin')
  expect(second.user, where).toEqual({ id: who.loginId, name: `Dr. ${who.loginName}` })
  expect(keys(second.specialist), where).toEqual(['name', 'user'])
  expect((second.specialist as Json).user, where).toEqual({ id: who.loginId, name: who.loginName })

  // 3. A doctor row that points at a login: the login's id and name, nothing else of the login.
  const third = doctorOf('direct')
  expect(third.user, where).toEqual({ id: who.directId, name: `Dr. ${who.directName}` })
  expect(third.specialist, where).toBeNull()

  // Nothing the specialist or the logins keep is anywhere in the answer.
  for (const secret of Object.values(SECRET))
    expect(text, `${where}: ${secret}`).not.toContain(secret)
  for (const key of HIDDEN_KEYS) expect(text, `${where}: ${key}`).not.toContain(`"${key}"`)
}

describe.skipIf(noDb)(
  'the appointment reads send the doctor’s name and id and nothing else',
  () => {
    afterEach(() => {
      sandbox.db = null
      vi.clearAllMocks()
    })

    it('GET /api/appointments', async () => {
      await inSandbox(async (tx) => {
        const who = await threeDoctors(tx)

        // The visit of each doctor, by its patient (the database may hold other visits).
        const answers: Record<string, { doctor: Json }> = {}
        let text = ''
        for (const label of ['noLogin', 'withLogin', 'direct'] as const) {
          const res = await get(`?patientId=${who.visits[label].patientId}`)
          expect(res.status, label).toBe(200)
          const rows = res.json.data as Array<{ patientId: string; doctor: Json }>
          expect(rows, label).toHaveLength(1)
          answers[label] = rows[0]
          text += res.text
        }

        expectNamedOnly(who, (label) => answers[label].doctor, text, 'list')
      })
    })

    it('GET /api/appointments/:id', async () => {
      await inSandbox(async (tx) => {
        const who = await threeDoctors(tx)

        const answers: Record<string, { doctor: Json }> = {}
        let text = ''
        for (const label of ['noLogin', 'withLogin', 'direct'] as const) {
          const res = await get(`/${who.visits[label].appointmentId}`)
          expect(res.status, label).toBe(200)
          answers[label] = res.json.data as { doctor: Json }
          text += res.text
        }

        expectNamedOnly(who, (label) => answers[label].doctor, text, 'single')
      })
    })
  }
)
