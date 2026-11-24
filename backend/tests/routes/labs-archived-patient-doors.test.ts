/**
 * Task 8.21-E — the lab doors that name a case (or a photo of one) by its id leave an ARCHIVED patient's
 * case to the Administrator (DB-free).
 *
 * The owner's rule (2026-11-23): an archived patient is visible only to an Administrator. Task 8.20-B2b made
 * the lab case list, its total and `GET /cases/:id` follow it, and ruled that the other doors that take a case
 * id "need the id of a hidden row, and no list reaches one". That was wrong for lab cases: "Lab bills to pay"
 * (`GET /cases/expense-ready`) keeps every bill (the lab must be paid) and so hands the case id of an archived
 * patient's bill to every `labs:read` holder. These doors answered for that id:
 *
 *   GET    /cases/:id/sms-preview     the text it would send, and the patient's phone number
 *   POST   /cases/:id/notify-patient  a real text to the archived patient's phone
 *   PATCH  /cases/:id                 changed the case
 *   DELETE /cases/:id                 deleted it, reversing its payment and its cost
 *   GET    /cases/:id/status-history  read its progress log
 *   POST   /cases/:id/photos          added a photo to it
 *   DELETE /photos/:id                removed one
 *
 * Each now asks `patientVisibleSql` and, for anyone but an Administrator, answers the 404 of a case that does
 * not exist (`{ error: 'Not found' }`, the answer `GET /cases/:id` already gives; that door shares the one
 * `visibleLabCase` condition and is in the table below too). `DELETE /photos/:id` keeps the idempotent 200 it
 * always gave for a photo that is not there AT ALL: only a photo of a hidden case is the 404. `POST
 * /cases/:id/clear-expense` is left open to every bill on purpose: paying the lab must work whoever the patient
 * is, and its answer carries the expense and the case id, no patient.
 *
 * Here the database is a stand-in that records the condition of every read and write
 * (tests/routes/_archived-recording-db.ts): the SQL each door asked is read, and a door that is not told a
 * case exists finds nothing. The same doors run against a real Postgres in
 * tests/integration/archived-patient-lists.test.ts, which proves the ROWS.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import ts from 'typescript'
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
vi.mock('../../src/lib/lab-sms', () => ({ composeLabUpdateMessage: vi.fn() }))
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

import { createAuditLog } from '../../src/lib/audit'
import {
  clearLabCaseExpense,
  reverseLabCaseCost,
  syncLabCaseCostAfterEdit,
} from '../../src/lib/lab-cost-accrual'
import { composeLabUpdateMessage } from '../../src/lib/lab-sms'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { sendSMS } from '../../src/lib/sms'
import { labsApp } from '../../src/routes/labs'
import { BACKEND_SRC, withoutComments } from '../unit/_source-scan'
import {
  fakeDb,
  hidesChildOf,
  NO_ARCHIVED_CONDITION,
  resetSeen,
  seen,
  sqlOf,
  valuesOf,
  whereOf,
  wheresOf,
} from './_archived-recording-db'

const app = new Hono<HonoEnv>().route('/api/labs', labsApp)

const ID = '11111111-1111-4111-8111-111111111111'
const PHOTO = '22222222-2222-4222-8222-222222222222'
const PHONE = '0244000002'

type Role = 'admin' | 'receptionist' | 'doctor' | 'lab_technician'
const NON_ADMINS: Role[] = ['receptionist', 'doctor', 'lab_technician']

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

const send = (method: string, path: string, body?: unknown) =>
  app.request(`/api/labs${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

/** What the real `composeLabUpdateMessage` answers for a case with a template: the text and who it goes to. */
const COMPOSED = {
  message: 'Hi Ama, your Crown is ready. - Denel Dental',
  patient: { id: 'p-2', phone: PHONE, doNotContact: false },
}

beforeEach(() => {
  resetSeen()
  vi.mocked(composeLabUpdateMessage).mockReset()
  vi.mocked(reverseLabCaseCost).mockReset()
  vi.mocked(syncLabCaseCostAfterEdit).mockReset()
  vi.mocked(clearLabCaseExpense).mockReset()
})
afterEach(() => vi.clearAllMocks())

/** The writes a route made on the stand-in (everything that is not a read), as `insert:lab_case_photos`... */
const writesMade = () => seen.reads.filter((r) => /^(insert|update|delete):/.test(r.via))

// ── The doors ────────────────────────────────────────────────────────────────

interface Door {
  /** The route, as the test names print it. */
  name: string
  call: () => Response | Promise<Response>
  /**
   * The reads that decide, by their `via` in the stand-in. Each carries the archived-patient condition for a
   * non-administrator and none for the Administrator (PATCH decides in two: the status it reads first, and the
   * update itself).
   */
  via: string[]
  /** The id condition the first of those reads keeps beside the archived one. */
  idCondition: string
  /**
   * Makes the case one the caller cannot see. The stand-in already finds nothing (its default), which is all a
   * door needs when the hiding is its SQL condition; this is for a door that needs more: whatever a door that
   * skipped its check would go on to use is primed, so a missing check shows as a 200 with data and never as a
   * crash that happens to be a 500 (the composer's answer), and a door that tells a hidden photo from a missing
   * one is told that the photo exists.
   */
  hidden?: () => void
  /** Makes the case exist for the caller: what the stand-in answers, and what the mocks hand back. */
  found: () => void
  /** What the door does for a case that exists. */
  served: (res: Response) => Promise<void>
  /** What a door must not have done for a case the caller cannot see: no text, no write, no read of its rows. */
  untouched: () => void
}

const CASE_ID_CONDITION = '"lab_cases"."id" = $'

const DOORS: Door[] = [
  {
    name: 'GET /cases/:id',
    call: () => send('GET', `/cases/${ID}`),
    // A relational read: the case with its patient and vendor.
    via: ['query:labCases.findFirst'],
    idCondition: CASE_ID_CONDITION,
    found: () => {
      seen.answers['query:labCases.findFirst'] = {
        id: ID,
        caseNumber: 'LC-1',
        patient: { id: 'p-2', name: 'Sarah Sackey', phone: PHONE, doNotContact: false },
        vendor: { id: 'v-1', name: 'Lab Ltd', type: 'external' },
      }
      seen.queues['select:lab_case_photos'] = [[{ id: PHOTO }]]
    },
    served: async (res) => {
      expect(res.status).toBe(200)
      const answer = (await res.json()) as { data: { id: string; photos: Array<{ id: string }> } }
      expect(answer.data.id).toBe(ID)
      expect(answer.data.photos.map((p) => p.id)).toEqual([PHOTO])
    },
    untouched: () => {
      // The case's photos are not read for a case the caller cannot see.
      expect(wheresOf('select:lab_case_photos')).toEqual([])
    },
  },
  {
    name: 'GET /cases/:id/sms-preview',
    call: () => send('GET', `/cases/${ID}/sms-preview?status=ready_for_insertion`),
    via: ['select:lab_cases'],
    idCondition: CASE_ID_CONDITION,
    hidden: () => {
      vi.mocked(composeLabUpdateMessage).mockResolvedValue(COMPOSED as never)
    },
    found: () => {
      seen.answers['select:lab_cases'] = [{ id: ID }]
      vi.mocked(composeLabUpdateMessage).mockResolvedValue(COMPOSED as never)
    },
    served: async (res) => {
      expect(res.status).toBe(200)
      expect(((await res.json()) as { data: unknown }).data).toEqual({
        hasTemplate: true,
        message: COMPOSED.message,
        phone: PHONE,
        doNotContact: false,
        hasPhone: true,
      })
    },
    untouched: () => {
      // The text names the patient and the preview carries the phone number: neither is composed.
      expect(composeLabUpdateMessage).not.toHaveBeenCalled()
    },
  },
  {
    name: 'POST /cases/:id/notify-patient',
    call: () => send('POST', `/cases/${ID}/notify-patient`, { status: 'ready_for_insertion' }),
    via: ['select:lab_cases'],
    idCondition: CASE_ID_CONDITION,
    hidden: () => {
      vi.mocked(composeLabUpdateMessage).mockResolvedValue(COMPOSED as never)
    },
    found: () => {
      seen.answers['select:lab_cases'] = [{ id: ID }]
      vi.mocked(composeLabUpdateMessage).mockResolvedValue(COMPOSED as never)
    },
    served: async (res) => {
      expect(res.status).toBe(200)
      expect(sendSMS).toHaveBeenCalledTimes(1)
      expect(vi.mocked(sendSMS).mock.calls[0][0]).toEqual([
        { phone: PHONE, message: COMPOSED.message, patientId: 'p-2' },
      ])
    },
    untouched: () => {
      expect(composeLabUpdateMessage).not.toHaveBeenCalled()
      expect(sendSMS).not.toHaveBeenCalled()
    },
  },
  {
    name: 'PATCH /cases/:id',
    call: () => send('PATCH', `/cases/${ID}`, { status: 'sent', notes: 'Sent to the lab' }),
    // It reads the case's status first and then updates it: both carry the condition.
    via: ['update:lab_cases', 'select:lab_cases'],
    idCondition: CASE_ID_CONDITION,
    found: () => {
      seen.answers['select:lab_cases'] = [{ status: 'ordered' }]
      seen.answers['update:lab_cases'] = [
        { id: ID, caseNumber: 'LC-1', serviceName: 'Crown', domain: 'internal', patientId: 'p-2' },
      ]
      vi.mocked(syncLabCaseCostAfterEdit).mockResolvedValue({ action: 'none' })
    },
    served: async (res) => {
      expect(res.status).toBe(200)
      expect(((await res.json()) as { data: { id: string } }).data.id).toBe(ID)
      expect(valuesOf('update:lab_cases')).toMatchObject({
        status: 'sent',
        notes: 'Sent to the lab',
      })
      expect(syncLabCaseCostAfterEdit).toHaveBeenCalledTimes(1)
    },
    untouched: () => {
      // The update ran, but its condition matches no row; nothing else that follows a saved edit happened.
      expect(syncLabCaseCostAfterEdit).not.toHaveBeenCalled()
      expect(createAuditLog).not.toHaveBeenCalled()
      expect(
        seen.reads.filter((r) => r.via.startsWith('insert:') || r.via.startsWith('delete:'))
      ).toEqual([])
    },
  },
  {
    name: 'DELETE /cases/:id',
    call: () => send('DELETE', `/cases/${ID}`),
    via: ['select:lab_cases'],
    idCondition: CASE_ID_CONDITION,
    found: () => {
      // The visibility read, then the row lock inside the transaction, which reads the same row.
      seen.answers['select:lab_cases'] = [{ id: ID, externalExpenseId: null }]
      vi.mocked(reverseLabCaseCost).mockResolvedValue({
        posted: false,
        reason: 'not_booked',
      } as never)
    },
    served: async (res) => {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true })
      expect(reverseLabCaseCost).toHaveBeenCalledTimes(1)
      expect(writesMade().map((w) => w.via)).toEqual(['delete:lab_cases'])
    },
    untouched: () => {
      // The transaction is never opened: no row lock, no reversal, no delete.
      expect(wheresOf('select:lab_cases')).toHaveLength(1)
      expect(reverseLabCaseCost).not.toHaveBeenCalled()
      expect(writesMade()).toEqual([])
    },
  },
  {
    name: 'GET /cases/:id/status-history',
    call: () => send('GET', `/cases/${ID}/status-history`),
    via: ['select:lab_cases'],
    idCondition: CASE_ID_CONDITION,
    found: () => {
      seen.answers['select:lab_cases'] = [{ id: ID }]
      // The page, then its count.
      seen.queues['select:lab_case_status_history'] = [
        [{ id: 'h-1', fromStatus: 'ordered', toStatus: 'sent' }],
        [{ n: 1 }],
      ]
    },
    served: async (res) => {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        success: true,
        data: [{ id: 'h-1', fromStatus: 'ordered', toStatus: 'sent' }],
        total: 1,
      })
    },
    untouched: () => {
      expect(wheresOf('select:lab_case_status_history')).toEqual([])
    },
  },
  {
    name: 'POST /cases/:id/photos',
    call: () =>
      send('POST', `/cases/${ID}/photos`, {
        photoUrl: 'https://example.test/impression.png',
        photoType: 'impression',
      }),
    via: ['select:lab_cases'],
    idCondition: CASE_ID_CONDITION,
    found: () => {
      seen.answers['select:lab_cases'] = [{ id: ID }]
      seen.answers['insert:lab_case_photos'] = [{ id: 'ph-1', labCaseId: ID }]
    },
    served: async (res) => {
      expect(res.status).toBe(200)
      expect(((await res.json()) as { data: { id: string } }).data.id).toBe('ph-1')
      expect(valuesOf('insert:lab_case_photos')).toMatchObject({
        labCaseId: ID,
        photoType: 'impression',
      })
    },
    untouched: () => {
      expect(writesMade()).toEqual([])
    },
  },
  {
    name: 'DELETE /photos/:id',
    call: () => send('DELETE', `/photos/${PHOTO}`),
    // The photo is found through its case: one read joins the two.
    via: ['select:lab_case_photos'],
    idCondition: '"lab_case_photos"."id" = $',
    hidden: () => {
      // The photo EXISTS but its case is hidden: the joined read finds nothing, the read after it (is there such
      // a photo at all?) finds the photo, and that is what makes the answer the 404.
      seen.queues['select:lab_case_photos'] = [[], [{ id: PHOTO }]]
    },
    found: () => {
      seen.answers['select:lab_case_photos'] = [{ id: PHOTO }]
    },
    served: async (res) => {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true })
      expect(writesMade().map((w) => w.via)).toEqual(['delete:lab_case_photos'])
      expect(whereOf('delete:lab_case_photos')).toContain('"lab_case_photos"."id" = $')
    },
    untouched: () => {
      expect(writesMade()).toEqual([])
    },
  },
]

describe.each(DOORS)('$name', (door) => {
  it.each(
    NON_ADMINS
  )('for the %s a case it cannot see is the 404 of a case that does not exist, and nothing is read, changed or sent', async (role) => {
    signInAs(role)
    door.hidden?.()

    const res = await door.call()

    expect(res.status).toBe(404)
    // The body of a case that is not there: it says nothing of a patient, and nothing says "archived".
    expect(await res.json()).toEqual({ error: 'Not found' })
    door.untouched()
  })

  it.each(
    NON_ADMINS
  )('for the %s the read that decides carries the archived-patient condition', async (role) => {
    signInAs(role)
    door.hidden?.()

    await door.call()

    for (const via of door.via) {
      expect(whereOf(via), `${via} is asked about the case's patient`).toMatch(
        hidesChildOf('lab_cases')
      )
    }
    expect(whereOf(door.via[0])).toContain(door.idCondition)
  })

  it('the Administrator is served, and the reads it makes carry no archived-patient condition', async () => {
    signInAs('admin')
    door.found()

    const res = await door.call()

    await door.served(res)
    for (const via of door.via) {
      expect(wheresOf(via).length, `${via} was read`).toBeGreaterThan(0)
      for (const where of wheresOf(via)) expect(where).not.toMatch(NO_ARCHIVED_CONDITION)
    }
  })

  it.each(
    NON_ADMINS
  )('the %s is served for a case the read finds (an active patient’s): nothing about the door changed', async (role) => {
    signInAs(role)
    door.found()

    const res = await door.call()

    await door.served(res)
  })
})

// ── Two doors with a rule of their own ───────────────────────────────────────

describe('DELETE /photos/:id for a photo that is not there at all keeps the answer it always gave', () => {
  it.each([
    ...NON_ADMINS,
    'admin',
  ] as const)('the %s is answered 200 { success: true }: the delete is idempotent, only a photo of a hidden case is the 404', async (role) => {
    signInAs(role)

    // Nothing finds a photo with that id: not the joined read, not the read after it.
    const res = await send('DELETE', `/photos/${PHOTO}`)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
  })
})

describe('POST /cases/:id/photos decides before it reads the body', () => {
  const raw = (body: string) =>
    app.request(`/api/labs/cases/${ID}/photos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })

  it.each(
    NON_ADMINS
  )('for the %s a hidden case is the 404 whatever the body holds: nothing, an incomplete one, or no JSON at all', async (role) => {
    signInAs(role)

    for (const body of ['{}', '{"photoUrl":"https://example.test/x.png"}', 'this is not json']) {
      const res = await raw(body)
      expect(res.status, body).toBe(404)
      expect(await res.json(), body).toEqual({ error: 'Not found' })
    }
    expect(writesMade()).toEqual([])
  })

  it('a case the read finds still gets the 400 for an incomplete body: the validation is unchanged', async () => {
    signInAs('receptionist')
    seen.answers['select:lab_cases'] = [{ id: ID }]

    const res = await raw('{}')

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'photoUrl, photoType required' })
    expect(writesMade()).toEqual([])
  })
})

// ── The exception: paying the lab ────────────────────────────────────────────

describe('POST /cases/:id/clear-expense stays open to every bill (paying the lab must work whoever the patient is)', () => {
  const EXPENSE = {
    id: 'e-1',
    category: 'lab_work',
    description: 'Lab case LC-2 — Lab Ltd: Crown',
    amount: 40000,
    paidTo: 'Lab Ltd',
    status: 'paid',
  }

  it.each([
    ...NON_ADMINS,
    'admin',
  ] as const)('the %s pays the lab: no archived-patient condition anywhere, and no patient in the answer', async (role) => {
    signInAs(role)
    vi.mocked(clearLabCaseExpense).mockResolvedValue({
      ok: true,
      expense: EXPENSE,
      caseNumber: 'LC-2',
      accrued: true,
      trueUp: 0,
    } as never)

    const res = await send('POST', `/cases/${ID}/clear-expense`, {
      amount: 40000,
      paymentMethod: 'cash',
    })

    expect(res.status).toBe(200)
    const answer = (await res.json()) as { success: boolean; data: Record<string, unknown> }
    expect(answer).toEqual({ success: true, data: { expense: EXPENSE, caseId: ID } })
    // The case is paid for by its id, with nothing asked about who the patient is.
    expect(clearLabCaseExpense).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ labCaseId: ID, userId: `u-${role}` })
    )
    for (const read of seen.reads) expect(sqlOf(read.where)).not.toMatch(NO_ARCHIVED_CONDITION)
    expect(seen.reads.filter((r) => r.via === 'select:lab_cases')).toEqual([])
  })
})

// ── No door that names a case can be added without the rule ──────────────────

/**
 * What this scan does NOT see (the same blind spots as check (a2) of tests/unit/patient-doors-are-reviewed.test.ts,
 * accepted for the one file that serves lab cases; the spot checks above and the real-database file are what
 * stand behind them):
 *   - a route registered with `labsApp.on(...)`, or on another receiver (`labsApp` is the only name it reads);
 *   - a route mounted through a sub-router, or in another file of `routes/`;
 *   - a route whose path is not a string literal (the registration count below fails for that one);
 *   - a door under another prefix than `/cases/:` or `/photos/:`, such as `/case/:id/...` (`namesACase`);
 *   - `asksTheRule` is a TEXT match on the handler's code (comments are removed first): a call that sits in dead
 *     code, or is made on the wrong id, satisfies it. The nine pinned routes and the SQL assertions of the door
 *     table are what catch that.
 */

/** Every `labsApp.<method>('<path>', ..., handler)` registration: its method, path and the handler's code. */
function labRoutes(code: string): Array<{ key: string; path: string; handler: string }> {
  const source = ts.createSourceFile(
    'labs.ts',
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  )
  const found: Array<{ key: string; path: string; handler: string }> = []
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'labsApp' &&
      ['get', 'post', 'put', 'patch', 'delete'].includes(node.expression.name.text)
    ) {
      const [first] = node.arguments
      if (first && ts.isStringLiteralLike(first)) {
        const method = node.expression.name.text.toUpperCase()
        found.push({
          key: `${method} ${first.text}`,
          path: first.text,
          handler: node.arguments[node.arguments.length - 1].getText(source),
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** A route names a lab case, or a photo of one, when a parameter follows `/cases/` or `/photos/`. */
const namesACase = (path: string) => path.startsWith('/cases/:') || path.startsWith('/photos/:')

/** The handler asks whether the case's patient is archived: its own condition, or the read that wraps it. */
const asksTheRule = (handler: string) =>
  ['labCaseVisibleTo(', 'visibleLabCase(', 'patientVisibleSql('].some((call) =>
    handler.includes(call)
  )

/** The routes that name a case and are NOT asked the rule, each with why (reviewed 2026-11-24, Task 8.21-E). */
const REVIEWED_EXCEPTIONS: Record<string, string> = {
  'POST /cases/:id/clear-expense':
    'paying the lab must work for every bill, or account 2150 stays standing; its answer carries the expense and the case id, no patient',
}

/**
 * The routes of a `labs.ts` text that name a case or a photo and do not ask the rule, but for the reviewed
 * exception, as `GET /cases/:id/extra`. Takes the file's text (comments and all) so a test can hand it a
 * synthetic one: the real file with a door added.
 */
function unguardedCaseDoors(text: string): string[] {
  return labRoutes(withoutComments(text))
    .filter((r) => namesACase(r.path) && !(r.key in REVIEWED_EXCEPTIONS) && !asksTheRule(r.handler))
    .map((r) => r.key)
}

describe('every route of routes/labs.ts that names a case or a photo asks the archived-patient rule', () => {
  const source = readFileSync(join(BACKEND_SRC, 'routes/labs.ts'), 'utf8')
  const code = withoutComments(source)
  const named = labRoutes(code).filter((r) => namesACase(r.path))

  it('the scan sees a door that asks and one that does not (so it cannot go blind)', () => {
    const synthetic = [
      "labsApp.get('/cases/:id/extra', async (c) => { return c.json({}) })",
      "labsApp.get('/cases/:id/ok', async (c) => { await labCaseVisibleTo(db, id, user) })",
      "labsApp.get('/cases/expense-ready', async (c) => { return c.json({}) })",
      "labsApp.delete('/photos/:id', async (c) => { return c.json({}) })",
    ].join('\n')

    const routes = labRoutes(synthetic)

    expect(routes.map((r) => [r.key, namesACase(r.path), asksTheRule(r.handler)])).toEqual([
      ['GET /cases/:id/extra', true, false],
      ['GET /cases/:id/ok', true, true],
      ['GET /cases/expense-ready', false, false],
      ['DELETE /photos/:id', true, false],
    ])
  })

  it('finds every registration of the file, and the nine that name a case or a photo', () => {
    const registrations = code.match(/labsApp[.](get|post|put|patch|delete)[(]/g) ?? []
    expect(labRoutes(code)).toHaveLength(registrations.length)
    expect(named.map((r) => r.key).sort()).toEqual([
      'DELETE /cases/:id',
      'DELETE /photos/:id',
      'GET /cases/:id',
      'GET /cases/:id/sms-preview',
      'GET /cases/:id/status-history',
      'PATCH /cases/:id',
      'POST /cases/:id/clear-expense',
      'POST /cases/:id/notify-patient',
      'POST /cases/:id/photos',
    ])
  })

  it('each asks the rule, but the reviewed exception', () => {
    expect(
      unguardedCaseDoors(source),
      'a door that names a lab case must answer the 404 of a missing case for an archived patient (labCaseVisibleTo or patientVisibleSql)'
    ).toEqual([])
  })

  it('a door added to the real file without the rule is found (a synthetic file: the real one plus an extra door)', () => {
    const withExtraDoors = [
      source,
      "labsApp.get('/cases/:id/extra', async (c) => c.json({ ok: true }))",
      "labsApp.delete('/photos/:id/crop', async (c) => c.json({ ok: true }))",
    ].join('\n')

    expect(unguardedCaseDoors(withExtraDoors)).toEqual([
      'GET /cases/:id/extra',
      'DELETE /photos/:id/crop',
    ])
  })

  it('a door that asks is not flagged, a rule only MENTIONED in a comment does not count, and a door of another shape is not a case door', () => {
    const asks = [
      source,
      "labsApp.get('/cases/:id/ok', async (c) => { await labCaseVisibleTo(db, id, user) })",
      "// labsApp.get('/cases/:id/commented', async (c) => c.json({}))",
      "labsApp.get('/vendors/:id/extra', async (c) => c.json({}))",
    ].join('\n')
    expect(unguardedCaseDoors(asks)).toEqual([])

    const mentioned = [
      source,
      "labsApp.get('/cases/:id/mention', async (c) => {",
      '  // patientVisibleSql( is asked somewhere else',
      '  return c.json({})',
      '})',
    ].join('\n')
    expect(unguardedCaseDoors(mentioned)).toEqual(['GET /cases/:id/mention'])
  })

  it('the reviewed exception still exists and still does not ask it (a stale entry would hide a door)', () => {
    for (const key of Object.keys(REVIEWED_EXCEPTIONS)) {
      const route = named.find((r) => r.key === key)
      expect(route, `${key} is still a route of the file`).toBeDefined()
      expect(
        asksTheRule(route?.handler ?? ''),
        `${key} is an exception because it does not ask`
      ).toBe(false)
    }
  })

  it('writes the lab case condition once, in visibleLabCase: a second copy could drift from the first', () => {
    // `GET /cases/:id` used to build it inline. The photo door's own condition is on the photo's id, not the case's.
    expect(code.split('and(eq(labCases.id, id), patientVisibleSql(').length - 1).toBe(1)
  })
})
