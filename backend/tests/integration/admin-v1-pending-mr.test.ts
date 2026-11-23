/**
 * Pending-medical-record smoke tests — covers the previously-missing creation
 * path (`ensurePendingMedicalRecord`, behind POST /api/medical-records/pending).
 * Before this, nothing ever inserted a pending_medical_records row, so the
 * doctor's check-in queue stayed permanently empty.
 *
 * Run with `doppler run -- pnpm --filter backend test`. Every test runs inside
 * `withRollback` (always rolled back; the shared dev DB is never mutated).
 */

import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { DB } from '../../src/db'
import { appointments, doctors, pendingMedicalRecords } from '../../src/db/schema'
import {
  completePendingMedicalRecords,
  ensurePendingMedicalRecord,
} from '../../src/lib/pending-medical-record-service'
import { makePatient, makeSpecialist } from './_fixtures'
import { noDb, withRollback } from './_setup'

/** A `doctors` row sourced from a specialist (satisfies the source-XOR check). */
async function makeDoctor(tx: DB, specialistId: string): Promise<string> {
  const [d] = await tx
    .insert(doctors)
    .values({ specialistId, specialty: 'IT Dentistry' })
    .returning()
  return d.id
}

async function makeAppointment(tx: DB, patientId: string, doctorId: string): Promise<string> {
  const [a] = await tx
    .insert(appointments)
    .values({
      patientId,
      doctorId,
      date: new Date(),
      status: 'checked_in',
      type: 'consultation',
    })
    .returning()
  return a.id
}

describe.skipIf(noDb)('admin-v1 — pending medical record on check-in', () => {
  it('creates a pending record for a checked-in patient', async () => {
    await withRollback(async (tx) => {
      const patientId = await makePatient(tx)
      const doctorId = await makeDoctor(tx, await makeSpecialist(tx))

      const rec = await ensurePendingMedicalRecord(tx, { patientId, doctorId })
      expect(rec.id).toBeTruthy()
      expect(rec.status).toBe('pending')
      expect(rec.patientId).toBe(patientId)
      expect(rec.doctorId).toBe(doctorId)
    })
  })

  it('is idempotent — a re-fired check-in reuses the open pending row', async () => {
    await withRollback(async (tx) => {
      const patientId = await makePatient(tx)
      const doctorId = await makeDoctor(tx, await makeSpecialist(tx))

      const first = await ensurePendingMedicalRecord(tx, { patientId, doctorId })
      const second = await ensurePendingMedicalRecord(tx, { patientId, doctorId })
      expect(second.id).toBe(first.id)

      const rows = await tx.query.pendingMedicalRecords.findMany({
        where: and(
          eq(pendingMedicalRecords.patientId, patientId),
          eq(pendingMedicalRecords.doctorId, doctorId)
        ),
      })
      expect(rows.length).toBe(1)
    })
  })

  it('dedups on the appointment when one is supplied', async () => {
    await withRollback(async (tx) => {
      const patientId = await makePatient(tx)
      const doctorId = await makeDoctor(tx, await makeSpecialist(tx))
      const appointmentId = await makeAppointment(tx, patientId, doctorId)

      const first = await ensurePendingMedicalRecord(tx, { patientId, doctorId, appointmentId })
      const second = await ensurePendingMedicalRecord(tx, { patientId, doctorId, appointmentId })
      expect(first.appointmentId).toBe(appointmentId)
      expect(second.id).toBe(first.id)
    })
  })

  // Task 8.15 (P2-28): saving a case stage closes the saving doctor's own notes; this is the one place
  // that decides which rows close.
  describe('completePendingMedicalRecords', () => {
    const statusOf = async (tx: DB, id: string) =>
      (await tx.select().from(pendingMedicalRecords).where(eq(pendingMedicalRecords.id, id)))[0]

    it('closes the doctor’s open notes for the patient and says how many', async () => {
      await withRollback(async (tx) => {
        const patientId = await makePatient(tx)
        const doctorId = await makeDoctor(tx, await makeSpecialist(tx))
        const a1 = await makeAppointment(tx, patientId, doctorId)
        const a2 = await makeAppointment(tx, patientId, doctorId)
        const one = await ensurePendingMedicalRecord(tx, { patientId, doctorId, appointmentId: a1 })
        const two = await ensurePendingMedicalRecord(tx, { patientId, doctorId, appointmentId: a2 })

        const closed = await completePendingMedicalRecords(tx, { patientId, doctorId })

        expect(closed).toBe(2)
        for (const row of [one, two]) {
          const after = await statusOf(tx, row.id)
          expect(after.status).toBe('completed')
          expect(after.completedAt).toBeInstanceOf(Date)
        }
        // Nothing is left to close.
        expect(await completePendingMedicalRecords(tx, { patientId, doctorId })).toBe(0)
      })
    })

    it('leaves another doctor’s notes and another patient’s notes pending', async () => {
      await withRollback(async (tx) => {
        const patientId = await makePatient(tx)
        const otherPatient = await makePatient(tx)
        const doctorId = await makeDoctor(tx, await makeSpecialist(tx))
        const otherDoctor = await makeDoctor(tx, await makeSpecialist(tx))
        const mine = await ensurePendingMedicalRecord(tx, { patientId, doctorId })
        const theirs = await ensurePendingMedicalRecord(tx, { patientId, doctorId: otherDoctor })
        const elsewhere = await ensurePendingMedicalRecord(tx, {
          patientId: otherPatient,
          doctorId,
        })

        expect(await completePendingMedicalRecords(tx, { patientId, doctorId })).toBe(1)

        expect((await statusOf(tx, mine.id)).status).toBe('completed')
        expect((await statusOf(tx, theirs.id)).status).toBe('pending')
        expect((await statusOf(tx, elsewhere.id)).status).toBe('pending')
      })
    })
  })
})
