/**
 * Task 8.18, fix round 1 (the review's wide net) — `GET /api/patient-reminders` names the columns of the
 * specialist a reminder is for.
 *
 * The list loaded `with: { patient: true, targetSpecialist: true }`. A reminder for an external case is
 * aimed at the referring doctor (`targetType: 'specialist'`), and the whole `specialists` row went to
 * everyone who holds `appointments:read`: the TIN, the payout account, the commission and withholding-tax
 * rates, the calendar id, the contact e-mail and phone. The Overview's action items are the only reader
 * (`features/dashboard`): for such a reminder they show `targetSpecialist.name`, and nothing else of it.
 * The specialist now comes as named columns (`id`, `name`). The patient row is left as it was: reception and
 * the doctor read patients legitimately.
 *
 * DB-free: `getDb` hands back a stand-in that records the options the read was given;
 * `integration/specialist-relation-reads-columns.test.ts` runs the real route against the real driver.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'development',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn() }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))

import { getDb } from '../../src/db'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import {
  patientRemindersApp,
  REMINDER_TARGET_SPECIALIST_COLUMNS,
} from '../../src/routes/patient-reminders'

// ── Fake DB ───────────────────────────────────────────────────────────────────

type ReadOptions = {
  with?: { patient?: unknown; targetSpecialist?: unknown }
  [key: string]: unknown
}

/** The options every `patientReminders` relational read was given, in order. */
const asked: ReadOptions[] = []

const REMINDER = {
  id: 'rem-1',
  patientId: null,
  targetType: 'specialist',
  targetSpecialistId: 'sp-1',
  title: 'Lab case LC-000001: check completion + update referring doctor',
  reminderDate: '2026-11-14T08:00:00.000Z',
  status: 'pending',
  patient: null,
  targetSpecialist: { id: 'sp-1', name: 'Dr. Kofi Outside' },
}

function fakeDb() {
  return {
    query: {
      patientReminders: {
        findMany: vi.fn(async (options: ReadOptions) => {
          asked.push(options)
          return [REMINDER]
        }),
      },
    },
    // The list's total: `select({ count }).from(...).where(...)`.
    select: vi.fn(() => ({ from: () => ({ where: async () => [{ count: 1 }] }) })),
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/patient-reminders', patientRemindersApp)
  return app
}

const readList = (query = '') => buildApp().request(`/api/patient-reminders${query}`)

/** Every key of a `specialists` row that the reminder list must never send (the Overview shows the name). */
const SPECIALIST_KEYS_NOT_SENT = [
  'specialty',
  'profileImage',
  'contactEmail',
  'contactPhone',
  'tin',
  'registrationNumber',
  'specialistType',
  'userId',
  'gcalCalendarId',
  'defaultCommissionRate',
  'withholdingTaxRate',
  'payoutMethod',
  'payoutAccountDetails',
  'isActive',
  'staffId',
  'createdAt',
  'updatedAt',
]

beforeEach(() => {
  vi.mocked(getCurrentUser).mockResolvedValue({ id: 'u-rec', roleId: 'receptionist' } as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
  vi.mocked(getDb).mockImplementation(() => fakeDb() as never)
})
afterEach(() => {
  vi.clearAllMocks()
  asked.length = 0
})

// ── The allowed columns ───────────────────────────────────────────────────────

describe('the columns a reminder carries of the specialist it is for', () => {
  it('are exactly what the Overview reads: the id and the name', () => {
    expect(Object.keys(REMINDER_TARGET_SPECIALIST_COLUMNS).sort()).toEqual(['id', 'name'])
    for (const value of Object.values(REMINDER_TARGET_SPECIALIST_COLUMNS)) expect(value).toBe(true)
  })

  it('leave out the TIN, the payout account, the rates, the contact details and the rest', () => {
    for (const key of SPECIALIST_KEYS_NOT_SENT) {
      expect(REMINDER_TARGET_SPECIALIST_COLUMNS, `specialist.${key}`).not.toHaveProperty(key)
    }
  })
})

// ── The read ──────────────────────────────────────────────────────────────────

describe('GET /api/patient-reminders', () => {
  it('asks for the named specialist columns, never the whole row', async () => {
    const res = await readList()

    expect(res.status).toBe(200)
    expect(asked).toHaveLength(1)
    expect(asked[0].with?.targetSpecialist).toEqual({ columns: REMINDER_TARGET_SPECIALIST_COLUMNS })
    expect(asked[0].with?.targetSpecialist).not.toBe(true)
  })

  it('leaves the patient row as it was: reception reads patients', async () => {
    await readList()

    expect(asked[0].with?.patient).toBe(true)
  })

  it('still pages, filters and orders as before', async () => {
    await readList('?status=pending&limit=20&offset=40')

    expect(asked[0].limit).toBe(20)
    expect(asked[0].offset).toBe(40)
    expect(asked[0].where).toBeDefined()
    expect(asked[0].orderBy).toBeDefined()
  })

  it('answers the reminders with their total, as the Overview reads them', async () => {
    const res = await readList()

    expect(await res.json()).toEqual({ success: true, data: [REMINDER], total: 1 })
  })

  it('is still refused without appointments:read, and reads nothing', async () => {
    vi.mocked(checkPermission).mockResolvedValue(false)

    const res = await readList()

    expect(res.status).toBe(403)
    expect(asked).toEqual([])
  })
})
