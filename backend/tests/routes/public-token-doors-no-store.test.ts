/**
 * Final-fix V-17 (second final review R5, finding 12) — the public-token doors that carry more than the
 * confirmation page are never cached either.
 *
 * `GET /api/appointment-workflow/public/confirm/:token` was made `Cache-Control: no-store` (final review R2
 * #4). Two sibling doors answer anyone who holds a token and carry more: `GET /api/sign/:token` (the document
 * to sign: the signer, the document and its fields) and `GET /api/xrays/public/share/:token` (the patient's
 * first name and whose X-rays are shared). Each sets the header FIRST, so every answer carries it: the 200
 * and the not-found, the refused and the failed. The confirmation page's own 429 is pinned here too.
 *
 * The database is a fake; nothing is sent.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  signer: [] as Array<Record<string, unknown>>,
  instance: [] as Array<Record<string, unknown>>,
  fields: [] as Array<Record<string, unknown>>,
  link: [] as Array<Record<string, unknown>>,
  patient: [] as Array<Record<string, unknown>>,
  appointment: null as Record<string, unknown> | null,
}))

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
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => {
    const rowsOf = (table: unknown): Array<Record<string, unknown>> => {
      const name = (table as { [k: symbol]: unknown })[Symbol.for('drizzle:Name')]
      switch (name) {
        case 'document_signers':
          return state.signer
        case 'document_instances':
          return state.instance
        case 'document_fields':
          return state.fields
        case 'xray_share_links':
          return state.link
        case 'patients':
          return state.patient
        default:
          return []
      }
    }
    return {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            const rows = rowsOf(table)
            return Object.assign(Promise.resolve(rows), { limit: async () => rows })
          },
        }),
      }),
      insert: () => ({ values: async () => undefined }),
      query: { appointments: { findFirst: async () => state.appointment } },
    }
  }),
}))

import { issueSigningToken } from '../../src/lib/tokens'
import { appointmentWorkflowApp } from '../../src/routes/appointment-workflow'
import { signingApp } from '../../src/routes/signing'
import { xraysApp } from '../../src/routes/xrays'

const app = new Hono<HonoEnv>()
  .route('/api/sign', signingApp)
  .route('/api/xrays', xraysApp)
  .route('/api/appointment-workflow', appointmentWorkflowApp)

const NO_STORE = 'no-store'

beforeEach(() => {
  state.signer = []
  state.instance = []
  state.fields = []
  state.link = []
  state.patient = []
  state.appointment = null
})
afterEach(() => vi.clearAllMocks())

describe('GET /api/sign/:token', () => {
  const signer = {
    id: 's-1',
    instanceId: 'i-1',
    name: 'Dr Kofi',
    email: 'k@x.test',
    status: 'PENDING',
    order: 1,
  }
  const instance = {
    id: 'i-1',
    title: 'Consent',
    status: 'PENDING',
    signingOrder: 'PARALLEL',
    signedPdfUrl: null,
  }

  it('the document the signer is shown is not cached', async () => {
    state.signer = [signer]
    state.instance = [instance]
    state.fields = [{ id: 'f-1', type: 'SIGNATURE', page: 1, x: 1, y: 1, w: 1, h: 1, value: null }]

    const res = await app.request(`/api/sign/${await issueSigningToken('s-1')}`)

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(NO_STORE)
  })

  it('a signer that is not found is not cached', async () => {
    const res = await app.request(`/api/sign/${await issueSigningToken('s-9')}`)

    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe(NO_STORE)
  })

  it('a document that is not found is not cached', async () => {
    state.signer = [signer]

    const res = await app.request(`/api/sign/${await issueSigningToken('s-1')}`)

    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe(NO_STORE)
  })

  it('a token that does not verify (400) is not cached', async () => {
    const res = await app.request('/api/sign/not-a-token')

    expect(res.status).toBe(400)
    expect(res.headers.get('cache-control')).toBe(NO_STORE)
  })

  it('a turn that has not come (403) is not cached', async () => {
    state.signer = [{ ...signer, order: 2 }]
    state.instance = [{ ...instance, signingOrder: 'SEQUENTIAL' }]
    // The prior signer read answers the same fake rows: one is pending, so it is not this signer's turn.

    const res = await app.request(`/api/sign/${await issueSigningToken('s-1')}`)

    expect(res.status).toBe(403)
    expect(res.headers.get('cache-control')).toBe(NO_STORE)
  })
})

describe('GET /api/xrays/public/share/:token', () => {
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  const link = {
    id: 'l-1',
    patientId: 'p-1',
    recipientName: 'Dr Mensah',
    expiresAt: future,
    revokedAt: null,
    verifiedAt: null,
  }

  it('the share page (first name, recipient) is not cached', async () => {
    state.link = [link]
    state.patient = [{ id: 'p-1', name: 'Ama Mensah' }]

    const res = await app.request('/api/xrays/public/share/tok-1')

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(NO_STORE)
  })

  it('a link that is not found is not cached', async () => {
    const res = await app.request('/api/xrays/public/share/tok-1')

    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe(NO_STORE)
  })

  it('a revoked or an expired link (410) is not cached', async () => {
    state.link = [{ ...link, revokedAt: new Date().toISOString() }]
    const revoked = await app.request('/api/xrays/public/share/tok-1')
    expect(revoked.status).toBe(410)
    expect(revoked.headers.get('cache-control')).toBe(NO_STORE)

    state.link = [{ ...link, expiresAt: new Date(Date.now() - 1000).toISOString() }]
    const expired = await app.request('/api/xrays/public/share/tok-1')
    expect(expired.status).toBe(410)
    expect(expired.headers.get('cache-control')).toBe(NO_STORE)
  })
})

// The confirmation page set the header before every early return; its test pinned the 200 and the 404 only.
describe('GET /api/appointment-workflow/public/confirm/:token — the 429 and the empty token', () => {
  it('the rate-limited answer (429) is not cached either', async () => {
    const headers = { 'cf-connecting-ip': '10.77.0.1' }
    let last: Response | undefined
    // The per-token limit is 5 requests in 10 minutes: the sixth is refused.
    for (let i = 0; i < 6; i++) {
      last = await app.request('/api/appointment-workflow/public/confirm/limited-token', {
        headers,
      })
    }

    expect(last?.status).toBe(429)
    expect(last?.headers.get('cache-control')).toBe(NO_STORE)
    expect(last?.headers.get('retry-after')).toBeTruthy()
  })

  it('a request with no address the proxy vouches for is refused (429) and not cached', async () => {
    vi.stubEnv('TRUSTED_IP_MODE', 'enforce')
    try {
      const res = await app.request('/api/appointment-workflow/public/confirm/other-token')

      expect(res.status).toBe(429)
      expect(res.headers.get('cache-control')).toBe(NO_STORE)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('the 400 for an empty token cannot be reached: the route needs a token segment', async () => {
    // `if (!token) return 400` is belt and braces; a path with no token matches no route at all, so the
    // header is pinned on every answer that CAN occur (200, 404, 429 above).
    const res = await app.request('/api/appointment-workflow/public/confirm/')

    expect(res.status).toBe(404)
  })
})
