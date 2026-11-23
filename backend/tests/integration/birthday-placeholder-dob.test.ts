/**
 * Final-fix V-10 (final review R2 #6) — a placeholder date of birth is no birthday.
 *
 * `patients.dob` is required, so two routes store the placeholder 1900-01-01 for a patient they make
 * without a birth date; the one-time patient of an online booking has a PHONE as well. Every birthday
 * selector matches the month and the day alone, so on 1 January each of those patients "had a birthday"
 * and would have been texted "Happy Birthday" (real texts are on). The scheduler's birthday text and the
 * CRM auto-queue now ask `birthdayOnWhere` (`lib/patient-birthday.ts`): a date of birth in the year 1900
 * or earlier never counts, a real one still does, and so does a patient born in 1901.
 *
 * Runs the real selectors against a real Postgres in a `withRollback` sandbox (nothing is committed; the
 * sender is a mock, so no text leaves the machine). The patients are looked up by their own ids, whatever
 * else the database holds for 1 January.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/birthday-placeholder-dob.test.ts
 */
import { randomUUID } from 'node:crypto'
import { DEFAULT_CRM_POLICIES } from '@denel/utils'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import { patients, scheduledReminders } from '../../src/db/schema'

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
}))

import { runCrmAutoQueue, selectCrmAutoQueueCandidates } from '../../src/lib/crm-autoqueue'
import { hasRealBirthdayWhere, isRealBirthDate } from '../../src/lib/patient-birthday'
import { handleOnDate } from '../../src/lib/scheduler'
import { sendSMS } from '../../src/lib/sms'
import { resolveAudience } from '../../src/routes/crm'
import { makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

const mockSendSMS = vi.mocked(sendSMS)

// 1 January 2027, 09:00 clinic time: the placeholder 1900-01-01 matches this month and day.
const NOW = new Date(2027, 0, 1, 9, 0, 0)

const BORN = {
  /** What an online booking's one-time patient is stored with. */
  placeholder: new Date('1900-01-01T00:00:00Z'),
  /** The year 1900 or earlier is never a real date of birth. */
  earlier: new Date('1850-01-01T00:00:00Z'),
  /** No placeholder: the first year after it. */
  born1901: new Date('1901-01-01T00:00:00Z'),
  real: new Date('1990-01-01T00:00:00Z'),
}
type Label = keyof typeof BORN

/** Four patients with a phone, born on 1 January in the years above. */
async function makeBirthdayPatients(tx: DB): Promise<Record<Label, string>> {
  const ids = {} as Record<Label, string>
  for (const label of Object.keys(BORN) as Label[]) {
    const id = await makePatient(tx, `IT Birthday ${label} ${randomUUID().slice(0, 6)}`)
    await tx
      .update(patients)
      .set({ dob: BORN[label], phone: '+233241234567' })
      .where(eq(patients.id, id))
    ids[label] = id
  }
  return ids
}

/**
 * Control: asked for by month and day alone, the way every selector used to ask, the database returns
 * ALL four. It is the date check that leaves two of them out, and the fixtures really are on 1 January.
 */
async function expectAllFourMatchByMonthAndDay(tx: DB, ids: Record<Label, string>) {
  const rows = await tx
    .select({ id: patients.id })
    .from(patients)
    .where(
      and(
        inArray(patients.id, Object.values(ids)),
        sql`EXTRACT(MONTH FROM ${patients.dob}) = 1`,
        sql`EXTRACT(DAY FROM ${patients.dob}) = 1`
      )
    )
  expect(rows.map((r) => r.id).sort()).toEqual(Object.values(ids).sort())
}

/** A birthday reminder as the scheduler reads it, due a minute ago. */
function birthdayReminder() {
  return {
    id: randomUUID(),
    name: 'Birthday greetings',
    type: 'birthday',
    triggerType: 'on_date',
    scheduledAt: new Date(NOW.getTime() - 60_000),
    lastRunAt: null,
    status: 'pending',
    isActive: true,
    requiresConfirmation: false,
    confirmedAt: null,
    patientId: null,
    createdById: null,
    messageTemplate: 'Happy birthday {firstName}!',
  } as never
}

describe.skipIf(noDb)('a placeholder date of birth is no birthday [final-fix V-10]', () => {
  afterEach(() => vi.clearAllMocks())

  it("the CRM auto-queue's birthday query leaves out the placeholder and anyone born in 1900 or earlier, and keeps a real date, 1901 included", async () => {
    await withRollback(async (tx) => {
      const ids = await makeBirthdayPatients(tx)
      await expectAllFourMatchByMonthAndDay(tx, ids)

      const candidates = await selectCrmAutoQueueCandidates(tx, NOW)

      const birthdays = candidates.filter((c) => c.kind === 'birthday').map((c) => c.patientId)
      expect(birthdays).toContain(ids.real)
      expect(birthdays).toContain(ids.born1901)
      expect(birthdays).not.toContain(ids.placeholder)
      expect(birthdays).not.toContain(ids.earlier)
    })
  })

  it('a day of auto-queueing queues a confirm-first birthday text for the real dates and none for the placeholder', async () => {
    await withRollback(async (tx) => {
      const ids = await makeBirthdayPatients(tx)

      await runCrmAutoQueue(tx, NOW, DEFAULT_CRM_POLICIES)

      const rows = await tx
        .select({ patientId: scheduledReminders.patientId })
        .from(scheduledReminders)
        .where(inArray(scheduledReminders.patientId, Object.values(ids)))
      const queued = rows.map((r) => r.patientId)
      expect(queued).toContain(ids.real)
      expect(queued).toContain(ids.born1901)
      expect(queued).not.toContain(ids.placeholder)
      expect(queued).not.toContain(ids.earlier)
    })
  })

  it("the scheduler's birthday text goes to a real date of birth and never to the placeholder", async () => {
    await withRollback(async (tx) => {
      const ids = await makeBirthdayPatients(tx)
      await expectAllFourMatchByMonthAndDay(tx, ids)

      await handleOnDate(tx, birthdayReminder(), NOW)

      const sentTo = mockSendSMS.mock.calls.flatMap(([recipients]) =>
        recipients.flatMap((r) => (r.patientId ? [r.patientId] : []))
      )
      expect(sentTo).toContain(ids.real)
      expect(sentTo).toContain(ids.born1901)
      expect(sentTo).not.toContain(ids.placeholder)
      expect(sentTo).not.toContain(ids.earlier)
    })
  })
})

// Final-fix V-11 (V-10's follow-up): the same rule in the lists a person works from. The CRM audience feeds
// Bulk SMS (the test only builds it: `resolveAudience` sends nothing and no sender is reached), and the
// Birthday SMS list filters in JavaScript, so it asks the pure twin `isRealBirthDate`. The two forms
// of the rule must name the same year.
describe.skipIf(noDb)(
  'the lists a person sends from skip the placeholder too [final-fix V-11]',
  () => {
    afterEach(() => vi.clearAllMocks())

    it('Postgres and isRealBirthDate agree on every date around the placeholder year', async () => {
      await withRollback(async (tx) => {
        const dobs = [
          '1850-06-15T00:00:00Z',
          '1899-12-31T23:59:59Z',
          '1900-01-01T00:00:00Z', // the placeholder
          '1900-12-31T23:59:59Z', // the last second of the placeholder's year
          '1901-01-01T00:00:00Z', // the first second after it
          '1990-06-15T00:00:00Z',
        ]
        const ids: string[] = []
        for (const iso of dobs) {
          const id = await makePatient(tx, `IT Birthday agree ${randomUUID().slice(0, 6)}`)
          await tx
            .update(patients)
            .set({ dob: new Date(iso) })
            .where(eq(patients.id, id))
          ids.push(id)
        }

        const rows = await tx
          .select({
            dob: patients.dob,
            real: sql<boolean>`${hasRealBirthdayWhere()}`,
          })
          .from(patients)
          .where(inArray(patients.id, ids))

        expect(rows).toHaveLength(dobs.length)
        // The database's answer and the function's, date by date…
        for (const row of rows)
          expect(isRealBirthDate(row.dob), row.dob.toISOString()).toBe(row.real)
        // …and both are the rule: through 1900 is the placeholder, from 1901 is a birthday.
        expect(Object.fromEntries(rows.map((row) => [row.dob.toISOString(), row.real]))).toEqual({
          '1850-06-15T00:00:00.000Z': false,
          '1899-12-31T23:59:59.000Z': false,
          '1900-01-01T00:00:00.000Z': false,
          '1900-12-31T23:59:59.000Z': false,
          '1901-01-01T00:00:00.000Z': true,
          '1990-06-15T00:00:00.000Z': true,
        })
      })
    })

    it('the birthday segment of the Bulk SMS audience leaves out a date of birth in 1900 or earlier and offers a real one', async () => {
      await withRollback(async (tx) => {
        // The segment's window is asked of the database's own clock, so "today" is read from it: the same
        // month and day, in leap years so the day exists on 29 February too.
        const clock = await tx.execute<{ m: string; d: string; wraps: boolean }>(
          sql`SELECT TO_CHAR(NOW(), 'MM') AS m, TO_CHAR(NOW(), 'DD') AS d,
                   TO_CHAR(NOW(), 'MMDD') > TO_CHAR(NOW() + INTERVAL '7 days', 'MMDD') AS wraps`
        )
        const { m, d, wraps } = clock.rows[0]
        const bornIn = (year: number) => new Date(Date.UTC(year, Number(m) - 1, Number(d)))
        const make = async (label: string, year: number) => {
          const id = await makePatient(
            tx,
            `IT Birthday audience ${label} ${randomUUID().slice(0, 6)}`
          )
          await tx
            .update(patients)
            .set({ dob: bornIn(year), phone: '+233241234567' })
            .where(eq(patients.id, id))
          return id
        }
        const earlier = await make('earlier', 1896)
        const after = await make('after', 1904)
        const real = await make('real', 1992)

        const audience = await resolveAudience(tx, { segment: 'birthday' })

        const listed = audience.recipients.map((r) => r.patientId)
        expect(listed).not.toContain(earlier)
        // The segment's window cannot span the New Year (a limit it has always had: Dec 25-31 lists
        // nobody), so the two real dates are asked for only when it does not.
        if (!wraps) {
          expect(listed).toContain(after)
          expect(listed).toContain(real)
        }
      })
    })
  }
)
