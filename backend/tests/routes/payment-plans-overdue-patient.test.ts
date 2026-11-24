/**
 * The overdue-plans list carries what the dashboard needs to show a child's payment reminder as the
 * server sends it (Task 8.9: P2-25).
 *
 * "Remind" on the dashboard asks "Send payment reminder?" and shows the text the server will send
 * (`paymentReminderText`, @denel/utils). That text is addressed to a child's guardian by name, so the
 * list the card is drawn from has to carry the guardian's name along with the child flag and the
 * guardian's number. Without it the question would show "Dear Parent/Guardian" for a guardian the
 * clinic has a name for, while the server (which reads the patient itself) names them.
 */
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  findMany: vi.fn(async (_config: unknown) => [] as unknown[]),
}))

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
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({ query: { paymentPlans: { findMany: state.findMany } } })),
}))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn(), recordDiffAudit: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { paymentPlansApp } from '../../src/routes/payment-plans'

const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'admin' }

const app = new Hono<HonoEnv>()
app.route('/api/payment-plans', paymentPlansApp)

async function list(path: string) {
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
  const res = await app.request(path)
  expect(res.status).toBe(200)
  const config = state.findMany.mock.calls[0][0] as {
    with: { patient: { columns: Record<string, boolean> } }
  }
  return config.with.patient.columns
}

afterEach(() => vi.clearAllMocks())

describe('the patient on each plan of the overdue and outstanding lists (Task 8.9)', () => {
  const PATIENT_COLUMNS = {
    id: true,
    name: true,
    phone: true,
    patientId: true,
    isChild: true,
    guardianName: true,
    guardianPhone: true,
    // Asked to tell an archived patient from an active one: the Payments page's lists keep every plan (money
    // history), and an archived patient on them is cut down to its name and code for anyone but an Administrator
    // (Task 8.20-B2b; tests/routes/archived-patient-money-redaction.test.ts). Never sent beyond that.
    archived: true,
  }

  it('GET /overdue names the guardian along with the child flag and the guardian number', async () => {
    expect(await list('/api/payment-plans/overdue')).toEqual(PATIENT_COLUMNS)
  })

  it('GET /outstanding (the Payments page tab, the reports app) is the same list', async () => {
    expect(await list('/api/payment-plans/outstanding')).toEqual(PATIENT_COLUMNS)
  })
})
