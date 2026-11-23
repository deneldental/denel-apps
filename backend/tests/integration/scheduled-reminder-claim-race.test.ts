/**
 * Two ticks at the same moment send a queued reminder once — a real race on a real database (Task 8.9:
 * P2-44, Review Focus 4).
 *
 * tests/integration/scheduled-reminder-claim.test.ts proves what the claim's `UPDATE … RETURNING` decides
 * inside one transaction. This proves what only two connections can: when several ticks (or several
 * processes) read the same due row before any of them has written, Postgres makes the UPDATEs take
 * turns on the row, the later ones re-read it, find `lastRunAt` already stamped, and get no row back —
 * so exactly one of them sends. And a tick that dies after its claim never sends the reminder a second
 * time: the row is claimed, and nobody else may take it.
 *
 * A real pool, real concurrent statements: the rows are COMMITTED (`IT …` patient, removed in afterAll; a
 * leaked one shows in the residue check and is swept by any later committed-fixture file that calls
 * `sweepLeakedFixtures`). The sender is a mock: nothing is texted. The text names no date or time, so no
 * appointment fixtures are needed.
 *
 * ── Inert to the real scheduler ── The owner's backend may be running (real texts, node-cron) while this
 * file is, and a run that died between its inserts and `afterAll` would leave an ACTIVE, DUE, system-made
 * `pending` reminder for the node-cron tick to send. So the rows cannot be sent by it: each reminder
 * requires confirmation and has none (`processReminder` returns before it for such a row), the number is
 * one fixed fake number (never a random one that may belong to somebody), and the patient's birthday is a
 * leap day (the birthday text goes to every patient born today, and a 29 February comes round once in four
 * years). This file calls `claimDueReminder` / `handleOnDate` directly; neither reads
 * `requiresConfirmation`, so the tests below see no difference.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/scheduled-reminder-claim-race.test.ts
 */
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/branding', () => ({
  getBranding: vi.fn(async () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' })),
}))

import { patients, scheduledReminders } from '../../src/db/schema'
import { claimDueReminder, handleOnDate } from '../../src/lib/scheduler'
import { sendSMS } from '../../src/lib/sms'
import { isLocalDb } from './_session'
import { getTestDb, noDb } from './_setup'

const NOW = new Date('2026-11-10T12:00:00Z')
const TEXT = 'Hello {firstName}, from all of us at {clinicName}.'
/** One fixed, obviously fake number. */
const phone = '0240000081'

const db = noDb ? (null as never) : getTestDb()
let patientId = ''
const reminderIds: string[] = []

async function makeReminder(): Promise<typeof scheduledReminders.$inferSelect> {
  const [row] = await db
    .insert(scheduledReminders)
    .values({
      name: `IT race ${randomUUID().slice(0, 8)}`,
      type: 'patient_specific',
      triggerType: 'on_date',
      scheduledAt: NOW,
      messageTemplate: TEXT,
      isActive: true,
      status: 'pending',
      patientId,
      createdById: null,
      // Never sent by the real scheduler if this row outlives a crashed run (see the header).
      requiresConfirmation: true,
    })
    .returning()
  reminderIds.push(row.id)
  return row
}

const reload = async (id: string) =>
  (await db.select().from(scheduledReminders).where(eq(scheduledReminders.id, id)))[0]

const textsToPatient = () =>
  vi
    .mocked(sendSMS)
    .mock.calls.flatMap(([recipients]) => recipients)
    .filter((r) => r.phone === phone)

describe.skipIf(noDb || !isLocalDb)('overlapping ticks on one real row (Task 8.9)', () => {
  beforeAll(async () => {
    const [patient] = await db
      .insert(patients)
      .values({
        name: `IT Race ${randomUUID().slice(0, 8)}`,
        dob: new Date('1992-02-29'),
        gender: 'other',
        phone,
      })
      .returning({ id: patients.id })
    patientId = patient.id
  })

  afterEach(() => vi.clearAllMocks())

  afterAll(async () => {
    // The patient owns its reminders (ON DELETE CASCADE); the explicit delete is for a half-made fixture.
    for (const id of reminderIds)
      await db.delete(scheduledReminders).where(eq(scheduledReminders.id, id))
    if (patientId) await db.delete(patients).where(eq(patients.id, patientId))
  })

  it('five claims at the same moment: exactly one wins', async () => {
    const row = await makeReminder()

    const results = await Promise.all(
      Array.from({ length: 5 }, () => claimDueReminder(db, row, NOW))
    )

    expect(results.filter(Boolean)).toHaveLength(1)
    const after = await reload(row.id)
    expect(after.lastRunAt).toEqual(NOW)
    expect(after.status).toBe('pending')
  })

  it('three ticks at the same moment send the reminder once, and it ends sent', async () => {
    const row = await makeReminder()

    await Promise.all([
      handleOnDate(db, row, NOW),
      handleOnDate(db, row, NOW),
      handleOnDate(db, row, NOW),
    ])

    expect(textsToPatient().map((r) => r.message)).toHaveLength(1)
    expect(textsToPatient()[0].message).toMatch(/^Hello IT, from all of us at Smile Dental\.$/)
    const after = await reload(row.id)
    expect(after.status).toBe('sent')
    expect(after.lastRunAt).toEqual(NOW)
  })

  it('a tick that dies after its claim never lets the reminder go out twice', async () => {
    const row = await makeReminder()
    // The crashed tick: it won the claim and died before it wrote a result or sent anything.
    expect(await claimDueReminder(db, row, NOW)).toBe(true)

    // The tick that read the row BEFORE the crash, and the one that reads it AFTER, send nothing.
    await handleOnDate(db, row, new Date(NOW.getTime() + 15 * 60_000))
    await handleOnDate(db, await reload(row.id), new Date(NOW.getTime() + 30 * 60_000))

    expect(textsToPatient()).toEqual([])
    const after = await reload(row.id)
    // Left as the crash left it: claimed (`lastRunAt` set), still `pending`, never sent.
    expect(after.status).toBe('pending')
    expect(after.lastRunAt).toEqual(NOW)
  })
})
