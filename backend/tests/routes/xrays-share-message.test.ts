/**
 * The text staff copy to WhatsApp for an X-ray share link (POST /api/xrays/share), final review R2-9a.
 *
 * It wrote the expiry with `expiresAt.toLocaleDateString()`: the server's own locale and zone, so
 * the same link read `11/3/2026` on a US machine and `03/11/2026` on a British one — the ambiguity
 * `clinicDate` (@denel/utils) exists to remove. It is an outside dentist's message, so it is not a
 * patient text, but it reads the clinic's calendar day in the one written form every text uses.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'
import { inServerZone } from '../unit/_server-zone'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/public-urls', () => ({
  portalLink: (path: string) => `https://portal.test${path}`,
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    select: () => ({ from: () => ({ where: async () => [{ id: 'x-1', patientId: 'p-1' }] }) }),
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        returning: async () => [{ id: 'link-1', ...values }],
      }),
    }),
  })),
}))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { xraysApp } from '../../src/routes/xrays'

const app = new Hono<HonoEnv>().route('/api/xrays', xraysApp)

const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'doctor' }

async function share(expiryDays?: number): Promise<string> {
  const res = await app.request('/api/xrays/share', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      xrayRecordIds: ['x-1'],
      recipientName: 'Mensah',
      ...(expiryDays ? { expiryDays } : {}),
    }),
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { data: { preformattedMessage: string } }
  return body.data.preformattedMessage
}

beforeEach(() => {
  vi.mocked(getCurrentUser).mockResolvedValue(USER as never)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('the expiry in the share message is the clinic day, written one way (R2-9a)', () => {
  it('"10 Nov 2026" — not the server locale’s numeric form', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-03T10:00:00Z'))

    const message = await share(7)

    expect(message).toContain('\nLink expires: 10 Nov 2026\n')
    expect(message).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{4}/)
  })

  it('is the same on a server in a far-away zone', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-03T10:00:00Z'))

    const message = await inServerZone('Etc/GMT+12', () => share(7))

    expect(message).toContain('\nLink expires: 10 Nov 2026\n')
  })

  it('keeps the rest of the message as it was', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-03T10:00:00Z'))

    const message = await share(7)

    expect(message).toMatch(
      /^Dr\. Mensah, Denel Dental Clinic has shared X-ray images with you\.\nLink: https:\/\/portal\.test\/xray-share\/[0-9a-f]{32}\nAccess code: \d{6}\nLink expires: 10 Nov 2026\nIf you did not expect this, please contact the clinic\.$/
    )
  })
})
