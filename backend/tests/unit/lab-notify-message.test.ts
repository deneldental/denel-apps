/**
 * The per-status lab text to a patient (batch B1: 3-4, 3-5, 3-17).
 *
 *  - 3-5: a child has no phone of their own, so the lab technician could not text the parent
 *    ("Patient has no phone number"): the number is the guardian's for a child.
 *  - 3-17: "Hi Dr." — the greeting skips a title; a blank name is "Valued Patient", not "there".
 *  - 3-4: the expected date is written in clinic time like every other date in a text, not in the
 *    server's zone (a lab case due 12 Nov read 11 Nov on a server west of Accra).
 *
 * `composeLabUpdateMessage` runs for real against a fake database.
 */
import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { getTableName } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' })),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import type { DB } from '../../src/db'
import { composeLabUpdateMessage } from '../../src/lib/lab-sms'
import { inServerZone } from './_server-zone'

const PATIENT = {
  id: 'p-1',
  name: 'Ama Mensah',
  phone: '0240000001',
  isChild: false,
  guardianPhone: null,
  doNotContact: false,
}

function labDb(
  labCase: Record<string, unknown> | null,
  template: string | null = SMS_TEMPLATE_REGISTRY['lab_status:delayed'].defaultText
): DB {
  const templates = template === null ? [] : [{ messageTemplate: template }]
  const rowsOf = (table: unknown) =>
    getTableName(table as never) === 'reminder_templates' ? templates : []
  const query = (data: unknown[]) => {
    const q: Record<string, unknown> = {
      where: () => q,
      limit: () => q,
      // biome-ignore lint/suspicious/noThenProperty: a fake Drizzle query — awaitable as well as chainable.
      then: (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(data).then(res, rej),
    }
    return q
  }
  return {
    query: { labCases: { findFirst: async () => labCase ?? undefined } },
    select: () => ({ from: (table: unknown) => query(rowsOf(table)) }),
  } as unknown as DB
}

const CASE = {
  id: 'lc-1',
  serviceName: 'zirconia crown',
  expectedReturn: new Date('2026-11-12T00:00:00Z'),
  patient: PATIENT,
}

afterEach(() => vi.clearAllMocks())

describe('composeLabUpdateMessage', () => {
  it('fills the delayed text for an adult and gives their own number', async () => {
    const composed = await composeLabUpdateMessage(labDb(CASE), 'lc-1', 'delayed')

    expect(composed).toEqual({
      message:
        'Hi Ama, there is a short delay on your zirconia crown. New expected date: 12 Nov 2026. Apologies for the inconvenience. - Smile Dental',
      patient: { id: 'p-1', phone: '0240000001', doNotContact: false },
    })
  })

  it("gives a child's guardian number, since the child has none of their own (3-5)", async () => {
    const child = { ...PATIENT, phone: null, isChild: true, guardianPhone: '0200000002' }
    const composed = await composeLabUpdateMessage(
      labDb({ ...CASE, patient: child }),
      'lc-1',
      'delayed'
    )

    expect(composed).toMatchObject({ patient: { id: 'p-1', phone: '0200000002' } })
  })

  // Task 8.9 (P2-25): the guardian's number is the one texted, so the lab update greets the guardian
  // and says whose lab work it is. It used to say "Hi Kojo, your zirconia crown is ready" to a parent.
  describe('a child (Task 8.9)', () => {
    const CHILD = {
      ...PATIENT,
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: '0200000002',
    }
    const compose = (patient: Record<string, unknown>, status = 'delayed', template?: string) =>
      composeLabUpdateMessage(
        template === undefined
          ? labDb({ ...CASE, patient })
          : labDb({ ...CASE, patient }, template),
        'lc-1',
        status
      )

    it('greets the guardian by first name and names the child', async () => {
      expect(await compose(CHILD)).toEqual({
        message:
          'Hi Abena, there is a short delay on your zirconia crown for Kojo. New expected date: 12 Nov 2026. Apologies for the inconvenience. - Smile Dental',
        patient: { id: 'p-1', phone: '0200000002', doNotContact: false },
      })
      expect(
        await compose(
          CHILD,
          'ready_for_insertion',
          SMS_TEMPLATE_REGISTRY['lab_status:ready_for_insertion'].defaultText
        )
      ).toMatchObject({
        message:
          'Hi Abena, your zirconia crown for Kojo is ready. Please contact us to book your fitting appointment. - Smile Dental',
      })
    })

    it("with no guardian name it greets 'Parent/Guardian'", async () => {
      expect(await compose({ ...CHILD, guardianName: null })).toMatchObject({
        message: expect.stringMatching(
          /^Hi Parent\/Guardian, there is a short delay on your zirconia crown for Kojo\./
        ),
      })
    })

    it('a child reached on their own phone is greeted as themselves, and nothing says "for"', async () => {
      expect(await compose({ ...CHILD, phone: '0240000009', guardianPhone: null })).toMatchObject({
        message: expect.stringMatching(/^Hi Kojo, there is a short delay on your zirconia crown\./),
        patient: { phone: '0240000009' },
      })
    })

    it('a text stored with the old tokens still fills ({firstName} is the patient)', async () => {
      expect(
        await compose(CHILD, 'sent', 'Hi {firstName}, your {service} is at the lab.')
      ).toMatchObject({
        message: 'Hi Kojo, your zirconia crown is at the lab.',
      })
    })
  })

  it('keeps the do-not-contact flag next to the number', async () => {
    const composed = await composeLabUpdateMessage(
      labDb({ ...CASE, patient: { ...PATIENT, doNotContact: true } }),
      'lc-1',
      'delayed'
    )

    expect(composed).toMatchObject({ patient: { doNotContact: true } })
  })

  it('greets by the first name that is not a title (3-17)', async () => {
    const composed = await composeLabUpdateMessage(
      labDb({ ...CASE, patient: { ...PATIENT, name: 'Dr. Ama Boateng' } }, 'Hi {firstName}'),
      'lc-1',
      'sent'
    )

    expect(composed).toMatchObject({ message: 'Hi Ama' })
  })

  it('greets a case with no patient name as "Valued Patient", not "there" (3-17)', async () => {
    const composed = await composeLabUpdateMessage(
      labDb({ ...CASE, patient: { ...PATIENT, name: '  ' } }, 'Hi {firstName}'),
      'lc-1',
      'sent'
    )

    expect(composed).toMatchObject({ message: 'Hi Valued Patient' })
  })

  it('writes the expected date in clinic time, whatever zone the server runs in (3-4)', async () => {
    const composed = await inServerZone('Etc/GMT+12', () =>
      composeLabUpdateMessage(labDb(CASE, 'Back by {expectedDate}'), 'lc-1', 'delayed')
    )
    expect(composed).toMatchObject({ message: 'Back by 12 Nov 2026' })
  })

  it('says TBD when there is no expected date, or it cannot be read', async () => {
    for (const expectedReturn of [null, undefined, 'not a date']) {
      const composed = await composeLabUpdateMessage(
        labDb({ ...CASE, expectedReturn }, 'Back by {expectedDate}'),
        'lc-1',
        'delayed'
      )
      expect(composed, String(expectedReturn)).toMatchObject({ message: 'Back by TBD' })
    }
  })

  it('has no message for a status with no template, and no case to compose for', async () => {
    expect(await composeLabUpdateMessage(labDb(CASE, null), 'lc-1', 'ordered')).toMatchObject({
      noTemplate: true,
      patient: { id: 'p-1' },
    })
    expect(await composeLabUpdateMessage(labDb(null), 'nope', 'sent')).toEqual({
      error: 'Case not found',
    })
  })
})
