/**
 * settings-domain-audit S5-B (CRM) against a real Postgres: `runCrmAutoQueue`
 * honours the birthday toggle, template and send time.
 *
 * (The two cases of `syncCrmReminderStages` left with it in walk Task 4.4,
 * P1-11: appointment reminders are set up in Scheduling only.)
 * Everything runs inside withRollback.
 */

import { DEFAULT_CRM_POLICIES } from '@denel/utils'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { patients, scheduledReminders } from '../../src/db/schema'
import { runCrmAutoQueue, selectCrmAutoQueueCandidates } from '../../src/lib/crm-autoqueue'
import { makePatient } from './_fixtures'
import { noDb, withRollback } from './_setup'

describe.skipIf(noDb)('CRM automation policies (S5-B)', () => {
  it('auto-queue: birthday toggle, template and send time', async () => {
    await withRollback(async (tx) => {
      const now = new Date()
      // `scanned` counts the follow-up candidates of the WHOLE database (a completed visit 48–72 h ago,
      // a patient who may be texted), and a database in use holds some: read how many there are before
      // the fixture exists, so what is asserted below is about the fixture patient alone.
      const followUpsAlreadyThere = (await selectCrmAutoQueueCandidates(tx, now)).filter(
        (c) => c.kind === 'followup'
      ).length
      const dob = new Date(1990, now.getMonth(), now.getDate(), 12, 0, 0)
      // The shared fixture fills every required patient column; only the
      // birthday-relevant fields are set here.
      const patientId = await makePatient(tx, 'IT Birthday Person')
      await tx
        .update(patients)
        .set({ dob, phone: '233200000001', doNotContact: false })
        .where(eq(patients.id, patientId))
      const p = { id: patientId }

      const off = await runCrmAutoQueue(tx, now, {
        ...DEFAULT_CRM_POLICIES,
        birthdayGreetings: false,
      })
      const rowsOff = await tx
        .select()
        .from(scheduledReminders)
        .where(eq(scheduledReminders.patientId, p.id))
      expect(rowsOff.filter((r) => r.name.startsWith('Birthday')).length).toBe(0)
      // With birthday greetings off the fixture patient (a birthday today, no visit) adds nothing to
      // what is scanned: only the follow-ups that were already there.
      expect(off.scanned).toBe(followUpsAlreadyThere)

      await runCrmAutoQueue(tx, now, {
        ...DEFAULT_CRM_POLICIES,
        birthdayGreetings: true,
        birthdaySendTime: '09:45',
        birthdayTemplate: 'HBD {firstName}',
      })
      const rows = (
        await tx.select().from(scheduledReminders).where(eq(scheduledReminders.patientId, p.id))
      ).filter((r) => r.name.startsWith('Birthday'))
      expect(rows.length).toBe(1)
      expect(rows[0].messageTemplate).toBe('HBD {firstName}')
      expect(rows[0].requiresConfirmation).toBe(true)
      expect(rows[0].scheduledAt?.getHours()).toBe(9)
      expect(rows[0].scheduledAt?.getMinutes()).toBe(45)
    })
  })
})
