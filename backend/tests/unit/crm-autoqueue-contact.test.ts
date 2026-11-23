/**
 * The CRM auto-queue reaches a child through the guardian (batch B1, 3-5).
 *
 * `selectCrmAutoQueueCandidates` skipped every patient with no `phone` — "nothing to send" — and a
 * child has none (the Edit sheet clears it), so a child's birthday and follow-up were never even
 * queued. It reads the number through `contactPhoneOf` now. The opted-out exclusion
 * (`doNotContact`) and the real query against Postgres are covered by
 * tests/integration/admin-v1-phase5.test.ts and crm-automation-policies.test.ts.
 */
import { DEFAULT_CRM_POLICIES } from '@denel/utils'
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import { runCrmAutoQueue, selectCrmAutoQueueCandidates } from '../../src/lib/crm-autoqueue'
import { freeFormSmsVars, renderSms } from '../../src/lib/sms-templates'

/**
 * A database that answers a select from `patients` / `appointments` / `scheduled_reminders`, however the
 * query goes on, and records the rows an insert is given.
 */
function fakeDb(rows: { patients?: unknown[]; appointments?: unknown[]; reminders?: unknown[] }) {
  const selects: Array<{ table: string; fields: Record<string, unknown>; wheres: unknown[] }> = []
  const inserted: Array<{ table: string; rows: Array<Record<string, unknown>> }> = []
  const answer = (data: unknown[], wheres: unknown[]) => {
    const query: Record<string, unknown> = {
      where: (condition: unknown) => {
        wheres.push(condition)
        return query
      },
      innerJoin: () => query,
      // biome-ignore lint/suspicious/noThenProperty: a fake Drizzle query — awaitable as well as chainable.
      then: (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(data).then(res, rej),
    }
    return query
  }
  const db = {
    select: (fields: Record<string, unknown>) => ({
      from: (table: unknown) => {
        const name = getTableName(table as never)
        const entry = { table: name, fields, wheres: [] as unknown[] }
        selects.push(entry)
        const data =
          name === 'patients'
            ? rows.patients
            : name === 'scheduled_reminders'
              ? rows.reminders
              : rows.appointments
        return answer(data ?? [], entry.wheres)
      },
    }),
    insert: (table: unknown) => ({
      values: (values: unknown) => {
        inserted.push({
          table: getTableName(table as never),
          rows: (Array.isArray(values) ? values : [values]) as Array<Record<string, unknown>>,
        })
        return Promise.resolve()
      },
    }),
  } as unknown as DB
  return { db, selects, inserted }
}

const NOW = new Date('2026-11-03T10:00:00Z')
const ADULT = {
  id: 'p-1',
  name: 'Ama Mensah',
  phone: '0240000001',
  isChild: false,
  guardianPhone: null,
}
const CHILD = {
  id: 'p-2',
  name: 'Kofi Mensah',
  phone: null,
  isChild: true,
  guardianPhone: '0200000002',
}

describe('selectCrmAutoQueueCandidates', () => {
  it("queues a child's birthday and follow-up at the guardian's number", async () => {
    const { db } = fakeDb({ patients: [ADULT, CHILD], appointments: [CHILD] })

    const candidates = await selectCrmAutoQueueCandidates(db, NOW)

    expect(candidates.map((c) => [c.patientId, c.kind, c.phone])).toEqual([
      ['p-1', 'birthday', '0240000001'],
      ['p-2', 'birthday', '0200000002'],
      ['p-2', 'followup', '0200000002'],
    ])
  })

  it('still leaves out a patient with nobody to text', async () => {
    const { db } = fakeDb({
      patients: [
        { ...ADULT, phone: null },
        { ...CHILD, guardianPhone: ' ' },
      ],
      appointments: [],
    })

    expect(await selectCrmAutoQueueCandidates(db, NOW)).toEqual([])
  })

  it("reads the guardian's columns in both queries", async () => {
    const { db, selects } = fakeDb({ patients: [], appointments: [] })

    await selectCrmAutoQueueCandidates(db, NOW)

    expect(selects.map((s) => s.table).sort()).toEqual(['appointments', 'patients'])
    for (const { fields } of selects) {
      expect(Object.keys(fields).sort()).toEqual(
        ['guardianPhone', 'id', 'isChild', 'name', 'phone'].sort()
      )
    }
  })

  // Task 8.12 (P2-32): the birthday and the follow-up query both leave out an archived patient, as
  // they leave out one who opted out. The fake cannot evaluate a condition, so the SQL is read; the
  // same rule runs against a real Postgres in tests/integration/admin-v1-phase5.test.ts.
  it('both queries ask for patients who are neither opted out nor archived', async () => {
    const { db, selects } = fakeDb({ patients: [], appointments: [] })

    await selectCrmAutoQueueCandidates(db, NOW)

    expect(selects).toHaveLength(2)
    for (const { table, wheres } of selects) {
      expect(wheres, table).toHaveLength(1)
      const { sql, params } = new PgDialect().sqlToQuery(wheres[0] as never)
      expect(sql, table).toContain('"patients"."doNotContact" = $')
      expect(sql, table).toContain('"patients"."archived" = $')
      expect(
        params.filter((p) => p === false),
        table
      ).toHaveLength(2)
    }
  })
})

// Final-fix V-10 (final review R2 #6): an online booking's one-time patient has a phone and the
// placeholder date of birth 1900-01-01, so on 1 January the birthday query would have queued a
// "Happy Birthday" for each of them. The birthday query now asks for a real date of birth too (the
// year after 1900, `lib/patient-birthday.ts`); the follow-up query has no date of birth. The fake
// cannot evaluate a condition, so the SQL is read; the same rule runs against a real Postgres in
// tests/integration/birthday-placeholder-dob.test.ts.
describe('the birthday query skips a placeholder date of birth (V-10)', () => {
  it('asks for the month and the day of today and for a real date of birth: the year after 1900', async () => {
    const { db, selects } = fakeDb({ patients: [], appointments: [] })

    await selectCrmAutoQueueCandidates(db, NOW)

    const birthday = selects.find((s) => s.table === 'patients')
    const { sql, params } = new PgDialect().sqlToQuery(birthday?.wheres[0] as never)
    expect(sql).toContain('EXTRACT(MONTH FROM "patients"."dob") = $')
    expect(sql).toContain('EXTRACT(DAY FROM "patients"."dob") = $')
    expect(sql).toContain('EXTRACT(YEAR FROM "patients"."dob") > $')
    expect(params).toContain(1900)
  })

  it('the follow-up query has no date of birth in it', async () => {
    const { db, selects } = fakeDb({ patients: [], appointments: [] })

    await selectCrmAutoQueueCandidates(db, NOW)

    const followUp = selects.find((s) => s.table === 'appointments')
    const { sql } = new PgDialect().sqlToQuery(followUp?.wheres[0] as never)
    expect(sql).not.toContain('"dob"')
  })
})

// Final-fix V-3 (final review R2 #5): the queued follow-up greeted `{firstName}`, the PATIENT, but a
// child's number is the guardian's (`contactPhoneOf`), so a guardian read "Hi Kofi, thank you for
// visiting …" on their own phone: register P2-25's complaint on a text outside SMS_TEMPLATE_REGISTRY, so
// `patient-texts-name-their-reader.test.ts` cannot see it. It greets `{recipientFirstName}` now — the
// scheduler fills it for a queued row through `freeFormSmsVars` (`handlePatientReminder`). The birthday
// text stays as it was: it celebrates the child. Rows already queued keep the text they were queued with.
describe('the queued follow-up greets whoever reads the phone (V-3)', () => {
  const CLINIC = 'Smile Dental'
  const queuedFollowUp = async () => {
    const { db, inserted } = fakeDb({ patients: [], appointments: [CHILD] })
    await runCrmAutoQueue(db, NOW, DEFAULT_CRM_POLICIES)
    const rows = inserted.filter((i) => i.table === 'scheduled_reminders').flatMap((i) => i.rows)
    return rows.find((r) => String(r.name).startsWith('Follow-up'))
  }

  it('is queued with {recipientFirstName} and no {firstName}', async () => {
    const row = await queuedFollowUp()

    expect(row).toBeDefined()
    expect(row?.messageTemplate).toContain('{recipientFirstName}')
    expect(row?.messageTemplate).not.toMatch(/\{firstName\}/i)
    expect(row?.patientId).toBe('p-2')
    expect(row?.requiresConfirmation).toBe(true)
  })

  it("filled the way the scheduler fills a queued row, a child's follow-up greets the guardian", async () => {
    const template = String((await queuedFollowUp())?.messageTemplate)

    const forChild = renderSms(
      template,
      freeFormSmsVars({
        patientName: 'Kofi Mensah',
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: '0200000002',
        clinicName: CLINIC,
      })
    )
    const forAdult = renderSms(
      template,
      freeFormSmsVars({ patientName: 'Ama Mensah', clinicName: CLINIC })
    )

    expect(forChild).toBe(
      'Hi Abena, thank you for visiting Smile Dental. How are you feeling after your recent treatment? Reply if you have any concerns.'
    )
    expect(forChild).not.toContain('Kofi')
    // An adult's text reads as it always did.
    expect(forAdult).toBe(
      'Hi Ama, thank you for visiting Smile Dental. How are you feeling after your recent treatment? Reply if you have any concerns.'
    )
    // Nothing is left in braces for sendSMS to hold.
    expect(forChild).not.toMatch(/[{}]/)
  })

  it('the birthday text is the clinic policy as it was: it still greets {firstName}, the child', async () => {
    const { db, inserted } = fakeDb({ patients: [CHILD], appointments: [] })

    await runCrmAutoQueue(db, NOW, DEFAULT_CRM_POLICIES)

    const rows = inserted.filter((i) => i.table === 'scheduled_reminders').flatMap((i) => i.rows)
    const birthday = rows.find((r) => String(r.name).startsWith('Birthday'))
    expect(birthday?.messageTemplate).toBe(DEFAULT_CRM_POLICIES.birthdayTemplate)
    expect(String(birthday?.messageTemplate)).toContain('{firstName}')
  })
})
