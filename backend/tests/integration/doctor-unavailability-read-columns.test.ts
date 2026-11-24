/**
 * Task 8.20-C (P2-151) — the blocked-time list names each block's doctor, and sends no more of him than his name
 * and the id of his login, on the real database.
 *
 * `GET /api/doctors/unavailability` loaded `doctor: { with: { user: true } }`: only the doctor's OWN login, the
 * whole row of it (e-mail, phone, role, ban state, ...), and nothing for a doctor made by Add specialist, who has
 * no login of his own (both of the clinic's doctors): the Blocked list wrote "Doctor", the calendar chip "Doctor
 * Blocked" and the detail dialog "Unknown Doctor". It now answers `doctor.user` the way the appointment reads do.
 * `tests/routes/doctors-unavailability-read.test.ts` pins what is ASKED (DB-free); this file runs the real route
 * against the real driver and looks at what is SENT, for a specialist whose every sensitive column is filled in,
 * a specialist who also has a login, and a doctor row that points at a login directly.
 *
 * Each test runs in a `withRollback` sandbox and the route is handed the sandbox (the `getDb` stand-in below):
 * nothing is committed.
 *
 *   cd backend && node ../.superpowers/sdd/production-walkthrough-plan/db-serial.cjs -- node scripts/dev-local.mjs vitest run tests/integration/doctor-unavailability-read-columns.test.ts
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'

// While a test is inside its sandbox, hand the route the sandbox's transaction, so it sees the rows the test
// inserted and everything is rolled back at the end.
const sandbox = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../src/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db')>()
  return { ...actual, getDb: (url: string) => (sandbox.db as DB | null) ?? actual.getDb(url) }
})
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import { doctors, doctorUnavailability, specialists, user as userTable } from '../../src/db/schema'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import type { HonoEnv } from '../../src/lib/types'
import { doctorsApp } from '../../src/routes/doctors'
import { noDb, withRollback } from './_setup'

const SECRET = {
  tin: `TIN-${randomUUID().slice(0, 8)}`,
  account: `ACC-${randomUUID().slice(0, 8)}`,
  calendar: `cal-${randomUUID().slice(0, 8)}@group.calendar.test`,
  specialistEmail: `spec-${randomUUID().slice(0, 8)}@doctor.test`,
  loginEmail: `login-${randomUUID().slice(0, 8)}@doctor.test`,
  directEmail: `direct-${randomUUID().slice(0, 8)}@doctor.test`,
  phone: `0301${Math.floor(1_000_000 + Math.random() * 9_000_000)}`,
}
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
  // The `doctors` row's own columns are not sent either: no screen reads them from a block.
  'specialty',
  'licenseNumber',
  'contactNumber',
]

type Json = Record<string, unknown>
type Block = {
  id: string
  doctorId: string
  reason: string | null
  startTime: string
  endTime: string
  doctor: Json
}

/** Run `fn` in a sandbox that the route's `getDb` also sees, as a signed-in receptionist. */
async function inSandbox(fn: (tx: DB) => Promise<void>): Promise<void> {
  await withRollback(async (tx) => {
    sandbox.db = tx
    try {
      vi.mocked(getCurrentUser).mockResolvedValue({
        id: 'u-reception',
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

async function get(query: string) {
  const app = new Hono<HonoEnv>()
  app.route('/api/doctors', doctorsApp)
  const res = await app.request(`/api/doctors/unavailability${query}`)
  const text = await res.text()
  return { status: res.status, text, json: JSON.parse(text) as { data: Block[] } }
}

const keys = (value: unknown) => Object.keys(value as object).sort()

const START = new Date('2031-03-04T10:00:00.000Z')
const END = new Date('2031-03-04T12:00:00.000Z')

/** Three doctors, each with a block of its own, every sensitive column filled in. */
async function threeDoctors(tx: DB) {
  /** A specialist with every sensitive column filled in, and the doctor row made from it. */
  const fullSpecialist = async (label: string, userId: string | null) => {
    const [s] = await tx
      .insert(specialists)
      .values({
        name: `IT Blocks ${label} ${randomUUID().slice(0, 6)}`,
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
      .values({
        specialistId: s.id,
        specialty: 'Orthodontics',
        licenseNumber: `LIC-${randomUUID().slice(0, 6)}`,
        contactNumber: '0200000123',
      })
      .returning()
    return { specialist: s, doctorId: d.id }
  }

  // 1. Made by Add specialist, no login (what both of the owner's doctors are).
  const noLogin = await fullSpecialist('no login', null)
  // 2. Made by Add specialist, and the specialist has a login of his own.
  const loginId = randomUUID()
  const loginName = `IT Blocks login ${loginId.slice(0, 6)}`
  await tx.insert(userTable).values({
    id: loginId,
    name: loginName,
    email: SECRET.loginEmail,
    phone: SECRET.phone,
    username: `itblocks${loginId.slice(0, 8)}`,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  const withLogin = await fullSpecialist('with login', loginId)
  // 3. A doctor row that points at a login directly (the seed's way).
  const directId = randomUUID()
  const directName = `IT Blocks direct ${directId.slice(0, 6)}`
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
    .values({ userId: directId, specialty: 'General', licenseNumber: 'LIC-DIRECT' })
    .returning()

  const blocks: Record<string, { blockId: string; doctorId: string }> = {}
  for (const [label, doctorId] of [
    ['noLogin', noLogin.doctorId],
    ['withLogin', withLogin.doctorId],
    ['direct', direct.id],
  ] as const) {
    const [b] = await tx
      .insert(doctorUnavailability)
      .values({ doctorId, startTime: START, endTime: END, reason: `IT Blocks ${label}` })
      .returning()
    blocks[label] = { blockId: b.id, doctorId }
  }
  return { blocks, noLogin, loginId, loginName, directId, directName }
}

describe.skipIf(noDb)(
  'the blocked-time list names each block’s doctor and sends nothing else of him',
  () => {
    afterEach(() => {
      sandbox.db = null
      vi.clearAllMocks()
    })

    it('GET /api/doctors/unavailability?doctorId=', async () => {
      await inSandbox(async (tx) => {
        const who = await threeDoctors(tx)

        // The block of each doctor, by his id (the database may hold other blocks).
        const answers: Record<string, Block> = {}
        let text = ''
        for (const label of ['noLogin', 'withLogin', 'direct'] as const) {
          const res = await get(`?doctorId=${who.blocks[label].doctorId}`)
          expect(res.status, label).toBe(200)
          expect(res.json.data, label).toHaveLength(1)
          answers[label] = res.json.data[0]
          text += res.text
        }

        // 1. A doctor with no login of his own is NAMED, by the specialist: no e-mail, no phone, no id.
        const first = answers.noLogin
        expect(first.id).toBe(who.blocks.noLogin.blockId)
        expect(first.doctorId).toBe(who.blocks.noLogin.doctorId)
        expect(first.reason).toBe('IT Blocks noLogin')
        expect(new Date(first.startTime).getTime()).toBe(START.getTime())
        expect(new Date(first.endTime).getTime()).toBe(END.getTime())
        expect(first.doctor.user).toEqual({
          id: null,
          name: `Dr. ${who.noLogin.specialist.name}`,
        })
        // Only the doctor's id and the narrowed relations that were loaded.
        expect(keys(first.doctor)).toEqual(['id', 'specialist', 'user'])
        expect(first.doctor.specialist).toEqual({ name: who.noLogin.specialist.name, user: null })

        // 2. The login's id and name come with the specialist's, and are the doctor's.
        const second = answers.withLogin
        expect(second.doctor.user).toEqual({ id: who.loginId, name: `Dr. ${who.loginName}` })
        expect(keys(second.doctor.specialist)).toEqual(['name', 'user'])
        expect((second.doctor.specialist as Json).user).toEqual({
          id: who.loginId,
          name: who.loginName,
        })

        // 3. A doctor row that points at a login: the login's id and name, nothing else of the login.
        const third = answers.direct
        expect(third.doctor.user).toEqual({ id: who.directId, name: `Dr. ${who.directName}` })
        expect(third.doctor.specialist).toBeNull()

        // Nothing the specialist or the logins keep is anywhere in the answer.
        for (const secret of Object.values(SECRET)) expect(text, secret).not.toContain(secret)
        for (const key of HIDDEN_KEYS) expect(text, key).not.toContain(`"${key}"`)
      })
    })

    it('GET /api/doctors/unavailability (every block) carries the same doctors', async () => {
      await inSandbox(async (tx) => {
        const who = await threeDoctors(tx)

        const res = await get('')

        expect(res.status).toBe(200)
        const mine = new Map(res.json.data.map((b) => [b.id, b]))
        expect(mine.get(who.blocks.noLogin.blockId)?.doctor.user).toEqual({
          id: null,
          name: `Dr. ${who.noLogin.specialist.name}`,
        })
        expect(mine.get(who.blocks.withLogin.blockId)?.doctor.user).toEqual({
          id: who.loginId,
          name: `Dr. ${who.loginName}`,
        })
        expect(mine.get(who.blocks.direct.blockId)?.doctor.user).toEqual({
          id: who.directId,
          name: `Dr. ${who.directName}`,
        })
        for (const secret of Object.values(SECRET)) expect(res.text, secret).not.toContain(secret)
      })
    })
  }
)
