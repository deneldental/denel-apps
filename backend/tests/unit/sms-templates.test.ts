/**
 * How a text's placeholders are filled, and the clinic's name every patient text uses
 * (walk problems P1-12, P1-13, P1-35).
 *
 * `renderSms` matches a placeholder whatever its capitals, so the texts stored in the spelling the
 * first templates shipped with (`{Patientname}`, `{ClinicName}`) keep working, and it fills in ONE
 * pass, so a value is never read as a placeholder. `clinicNameForSms` is Clinic Info's Short name;
 * `getBranding` runs for real against a faked clinic_settings read.
 */
import { FREE_FORM_PLACEHOLDERS } from '@denel/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  stored: null as Record<string, unknown> | null,
  readFails: false,
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (state.readFails) throw new Error('connection refused')
            return state.stored ? [{ key: 'integration_branding', value: state.stored }] : []
          },
        }),
      }),
    }),
  })),
}))

import { clinicNameForSms, freeFormSmsVars, renderSms } from '../../src/lib/sms-templates'

afterEach(() => {
  state.stored = null
  state.readFails = false
})

describe('renderSms', () => {
  it('renderSms matches placeholder names whatever their capitals', () => {
    expect(
      renderSms('Dear {Patientname} ({PATIENTNAME}, {patientName}) at {ClinicName}', {
        patientName: 'Ama Mensah',
        clinicName: 'Denel Dental',
      })
    ).toBe('Dear Ama Mensah (Ama Mensah, Ama Mensah) at Denel Dental')
    // The variable's own capitals do not matter either.
    expect(renderSms('ID {patientId}', { PatientID: 'FD-2610-A7K3' })).toBe('ID FD-2610-A7K3')
  })

  it('a `$` in a value is not read as a replacement pattern', () => {
    expect(
      renderSms('Paid {amount} for {treatmentTypes}', { amount: '$&', treatmentTypes: "$1 $' $`" })
    ).toBe("Paid $& for $1 $' $`")
  })

  it('unknown placeholders are left as typed', () => {
    expect(renderSms('Hi {firstName}, see {Doctor} at {URL}', { firstName: 'Ama' })).toBe(
      'Hi Ama, see {Doctor} at {URL}'
    )
  })

  it('a value that looks like a placeholder is not expanded', () => {
    expect(
      renderSms('Hi {patientName}, your visit is at {time}', {
        patientName: '{time}',
        time: '10:30',
      })
    ).toBe('Hi {time}, your visit is at 10:30')
    expect(renderSms('{title} {due}', { title: '{due} soon', due: '(due 5 Nov)' })).toBe(
      '{due} soon (due 5 Nov)'
    )
  })

  it('writes a number as it is', () => {
    expect(renderSms('late {lateCount} times', { lateCount: 3 })).toBe('late 3 times')
  })
})

describe('clinicNameForSms', () => {
  it('is the Short name in Clinic Info', async () => {
    state.stored = { name: 'Smile Dental Clinic', shortName: 'Smile Dental' }

    expect(await clinicNameForSms()).toBe('Smile Dental')
  })

  it("falls back to the clinic's full name when the Short name is blank", async () => {
    state.stored = { name: 'Smile Dental Clinic', shortName: '   ' }

    expect(await clinicNameForSms()).toBe('Smile Dental Clinic')
  })

  it('is "Denel Dental" when nothing is stored (the built-in Short name)', async () => {
    expect(await clinicNameForSms()).toBe('Denel Dental')
  })

  it('is "Denel Dental", and does not throw, when the branding cannot be read', async () => {
    state.readFails = true

    await expect(clinicNameForSms()).resolves.toBe('Denel Dental')
  })
})

describe('freeFormSmsVars', () => {
  const sample = () =>
    freeFormSmsVars({
      patientName: 'Ama Mensah',
      clinicName: 'Denel Dental',
      date: 'Tue 3 Nov',
      time: '10:30',
    })

  it('fills every placeholder of the free-form set, aliases included', () => {
    const vars = sample()
    const filled = new Set(Object.keys(vars).map((name) => name.toLowerCase()))
    for (const p of FREE_FORM_PLACEHOLDERS) {
      for (const name of [p.token, ...(p.aliases ?? [])]) {
        expect(filled.has(name.toLowerCase()), name).toBe(true)
      }
    }
    expect(vars).toMatchObject({
      firstName: 'Ama',
      patientName: 'Ama Mensah',
      clinicName: 'Denel Dental',
      date: 'Tue 3 Nov',
      appointmentDate: 'Tue 3 Nov',
      time: '10:30',
      appointmentTime: '10:30',
    })
  })

  it('a reminder in any spelling a store may hold sends with nothing in braces', () => {
    expect(
      renderSms(
        'Hello {Patientname} ({firstName}), {date} at {time} = {appointmentDate} {appointmentTime} - {ClinicName}',
        sample()
      )
    ).toBe('Hello Ama Mensah (Ama), Tue 3 Nov at 10:30 = Tue 3 Nov 10:30 - Denel Dental')
  })

  it('takes the first word of the name, whatever the spacing', () => {
    expect(
      freeFormSmsVars({ patientName: '  Kofi   Boateng ', clinicName: 'x', date: 'd', time: 't' })
        .firstName
    ).toBe('Kofi')
  })

  // Batch B1, 3-17: a title is not a name — "Hi Dr.," / "Hi Nana," reached patients.
  it('skips a title: the first name of "Dr. Ama Boateng" is Ama', () => {
    const first = (patientName: string) =>
      freeFormSmsVars({ patientName, clinicName: 'x', date: 'd', time: 't' }).firstName
    expect(first('Dr. Ama Boateng')).toBe('Ama')
    expect(first('Mr John Doe')).toBe('John')
    expect(first('Nana Kwame Asante')).toBe('Kwame')
    expect(first('Dr.')).toBe('Dr.')
  })

  // Task 8.9 (P2-25): a child's text is addressed to the guardian whose number it goes to. The four
  // free-form senders (booking stage, 24-hour / 2-hour stage, patient reminder, birthday) take their
  // values from here, so the audience details are filled here, once.
  describe('who the text is for (Task 8.9)', () => {
    const when = { clinicName: 'Denel Dental', date: 'Tue 3 Nov', time: '10:30' }

    it('an adult is the reader, and nothing says whom the text is about', () => {
      expect(freeFormSmsVars({ patientName: 'Ama Mensah', ...when })).toMatchObject({
        recipientName: 'Ama Mensah',
        recipientFirstName: 'Ama',
        forPatient: '',
      })
    })

    it('a child with a guardian number → the guardian is the reader and the text names the child', () => {
      const vars = freeFormSmsVars({
        patientName: 'Kofi Mensah',
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: '0200000002',
        ...when,
      })
      expect(vars).toMatchObject({
        recipientName: 'Abena Mensimah',
        recipientFirstName: 'Abena',
        forPatient: ' for Kofi',
        // The older details keep their meaning: the patient.
        firstName: 'Kofi',
        patientName: 'Kofi Mensah',
      })
      expect(
        renderSms(
          'Hello {recipientName}, this is a reminder of your dental appointment{forPatient} on {date} at {time}.',
          vars
        )
      ).toBe(
        'Hello Abena Mensimah, this is a reminder of your dental appointment for Kofi on Tue 3 Nov at 10:30.'
      )
    })

    it('a child reached on their own phone is the reader, as for an adult', () => {
      expect(
        freeFormSmsVars({
          patientName: 'Kofi Mensah',
          isChild: true,
          guardianName: 'Abena Mensimah',
          guardianPhone: null,
          ...when,
        })
      ).toMatchObject({ recipientName: 'Kofi Mensah', recipientFirstName: 'Kofi', forPatient: '' })
    })

    // Task 8.9: a patient reminder whose patient has no upcoming appointment has no date and no time to
    // fill. They are LEFT OUT, not filled with something else, so the text still holds {date} and
    // {time} and the scheduler can see there is nothing to send.
    it('a text with no date and time leaves {date} and {time} as typed (they are not made up)', () => {
      const vars = freeFormSmsVars({ patientName: 'Ama Mensah', clinicName: 'Denel Dental' })

      for (const name of ['date', 'time', 'appointmentDate', 'appointmentTime'])
        expect(Object.keys(vars), name).not.toContain(name)
      expect(renderSms('Hi {firstName}, see you {date} at {Time} ({appointmentDate})', vars)).toBe(
        'Hi Ama, see you {date} at {Time} ({appointmentDate})'
      )
      // Everything else of the set is still there.
      expect(vars).toMatchObject({
        firstName: 'Ama',
        patientName: 'Ama Mensah',
        clinicName: 'Denel Dental',
        recipientName: 'Ama Mensah',
        recipientFirstName: 'Ama',
        forPatient: '',
      })
    })

    it('fills every detail of the free-form set, the new ones included, for every kind of reader', () => {
      const readers = [
        {},
        { isChild: true, guardianPhone: '0200000002' },
        { isChild: true, guardianName: 'Abena Mensimah', guardianPhone: '0200000002' },
      ]
      for (const reader of readers) {
        const vars = freeFormSmsVars({ patientName: 'Kofi Mensah', ...reader, ...when })
        const filled = new Set(Object.keys(vars).map((name) => name.toLowerCase()))
        for (const p of FREE_FORM_PLACEHOLDERS) {
          for (const name of [p.token, ...(p.aliases ?? [])]) {
            expect(filled.has(name.toLowerCase()), `${name} ${JSON.stringify(reader)}`).toBe(true)
          }
        }
      }
    })
  })
})
