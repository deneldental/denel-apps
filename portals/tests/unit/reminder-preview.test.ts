/**
 * What an admin previews in a reminder is what the patient gets (batch B1, 3-4 and 3-17).
 *
 * The scheduler, the booking text and the confirmation link wrote the day and time four different
 * ways, and the CRM previews a fifth, so what was previewed was not what was sent. Every text now
 * writes them with `clinicDayAndTime` (@denel/utils), and the preview uses the same function, so the
 * two cannot drift. The first name skips a title like the senders' does (`firstNameOf`).
 *
 * Task 8.9 (P2-37): a patient reminder's `{date}` and `{time}` are the patient's NEXT APPOINTMENT, looked
 * up when it is sent (they used to be the moment it was sent), so the preview takes the appointment
 * (`appointmentAt`), not the send time.
 */
import { clinicDayAndTime } from '@denel/utils'
import { describe, expect, it } from 'vitest'
import { previewReminder } from '@/shared/utils/reminder-preview'

describe('previewReminder', () => {
  it('writes the day and time of the appointment the way the senders write them', () => {
    expect(
      previewReminder('See you {date} at {time}', {
        clinicName: 'Smile Dental',
        appointmentAt: new Date('2026-11-03T10:30:00Z'),
      })
    ).toBe('See you Tue, 3 Nov at 10:30 am')
  })

  it('writes an afternoon time without a leading zero, and no seconds', () => {
    expect(
      previewReminder('{time}', {
        clinicName: 'x',
        appointmentAt: new Date('2026-11-03T15:05:09Z'),
      })
    ).toBe('3:05 pm')
  })

  it('is the very text the senders produce, for several instants', () => {
    for (const iso of ['2026-11-03T00:05:00Z', '2026-11-03T12:00:00Z', '2026-12-25T23:59:00Z']) {
      const sent = clinicDayAndTime(new Date(iso))
      expect(
        previewReminder('{date} / {time} / {appointmentDate} / {appointmentTime}', {
          clinicName: 'x',
          appointmentAt: new Date(iso),
        })
      ).toBe(`${sent.date} / ${sent.time} / ${sent.date} / ${sent.time}`)
    }
  })

  it('shows the registry sample when the appointment is not known', () => {
    expect(previewReminder('{date} at {time}', { clinicName: 'x' })).toBe('Tue, 3 Nov at 10:30 am')
    expect(previewReminder('{date}', { clinicName: 'x', appointmentAt: new Date('nope') })).toBe(
      'Tue, 3 Nov'
    )
  })

  it('greets the chosen patient by the first name that is not a title', () => {
    expect(
      previewReminder('Hi {firstName}, {patientName}', {
        clinicName: 'Smile Dental',
        patientName: 'Dr. Ama Boateng',
      })
    ).toBe('Hi Ama, Dr. Ama Boateng')
  })

  it('leaves what a reminder cannot fill as typed', () => {
    expect(previewReminder('Confirm: {url} with {doctor}', { clinicName: 'x' })).toBe(
      'Confirm: {url} with {doctor}'
    )
  })

  // Task 8.9 (P2-25): who the text is addressed to, as the server fills it.
  describe('who the text is for (Task 8.9)', () => {
    const TEXT =
      'Hello {recipientName} ({recipientFirstName}), your appointment{forPatient} is soon.'

    it('an adult is greeted as themselves, and nothing says whom it is about', () => {
      expect(
        previewReminder(TEXT, { clinicName: 'x', patientName: 'Ama Mensah', isChild: false })
      ).toBe('Hello Ama Mensah (Ama), your appointment is soon.')
    })

    it('a child with a guardian number: the guardian is greeted and the child is named', () => {
      expect(
        previewReminder(TEXT, {
          clinicName: 'x',
          patientName: 'Kojo Mensah',
          isChild: true,
          guardianName: 'Abena Mensimah',
          guardianPhone: '0200000002',
        })
      ).toBe('Hello Abena Mensimah (Abena), your appointment for Kojo is soon.')
    })

    it("a child with no guardian name is 'Parent/Guardian'; on their own phone, themselves", () => {
      const child = { clinicName: 'x', patientName: 'Kojo Mensah', isChild: true }
      expect(previewReminder(TEXT, { ...child, guardianPhone: '0200000002' })).toBe(
        'Hello Parent/Guardian (Parent/Guardian), your appointment for Kojo is soon.'
      )
      expect(previewReminder(TEXT, { ...child, guardianName: 'Abena Mensimah' })).toBe(
        'Hello Kojo Mensah (Kojo), your appointment is soon.'
      )
    })

    it('shows the sample reader (and nothing after the appointment) when no patient is chosen', () => {
      expect(previewReminder(TEXT, { clinicName: 'x' })).toBe(
        'Hello Ama Mensah (Ama), your appointment is soon.'
      )
    })
  })
})
