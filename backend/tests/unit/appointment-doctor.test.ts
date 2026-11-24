/**
 * Task 8.20-C (P2-151) — `lib/appointment-doctor.ts`: a visit's or a block's doctor as a screen reads him.
 *
 * A doctor is a staff login OR a specialist, and a doctor made by Add specialist has no login of his own, so
 * `user` is built: the login's own `{ id, name }`, else the specialist's login's, else the specialist's own
 * name (`id: null`), the name carrying "Dr." once. Pure: no database.
 */
import { describe, expect, it } from 'vitest'
import {
  APPOINTMENT_ANSWER_COLUMNS,
  appointmentForAnswer,
  DOCTOR_LOGIN_COLUMNS,
  DOCTOR_NAME_RELATIONS,
  DOCTOR_SPECIALIST_COLUMNS,
  doctorForAnswer,
} from '../../src/lib/appointment-doctor'

describe('doctorForAnswer', () => {
  it('a doctor made by Add specialist has no login: `user` is the specialist’s name, with no id', () => {
    const doctor = doctorForAnswer({
      id: 'd-1',
      user: null,
      specialist: { name: 'Mathias Elorm', user: null },
    })

    expect(doctor.user).toEqual({ id: null, name: 'Dr. Mathias Elorm' })
  })

  it('the specialist’s login names him before the specialist row does, and gives its id', () => {
    const doctor = doctorForAnswer({
      user: null,
      specialist: { name: 'Specialist Row', user: { id: 'u-akua', name: 'Akua Login' } },
    })

    expect(doctor.user).toEqual({ id: 'u-akua', name: 'Dr. Akua Login' })
  })

  it('a doctor whose row points at a login keeps that login before any specialist', () => {
    const doctor = doctorForAnswer({
      user: { id: 'u-kofi', name: 'Kofi Mensah' },
      specialist: { name: 'Someone Else', user: { id: 'u-other', name: 'Other Login' } },
    })

    expect(doctor.user).toEqual({ id: 'u-kofi', name: 'Dr. Kofi Mensah' })
  })

  it('the title goes on once, and "Drew" is a name that gets one', () => {
    expect(doctorForAnswer({ user: { id: 'u-1', name: 'Dr. Kofi Mensah' } }).user?.name).toBe(
      'Dr. Kofi Mensah'
    )
    expect(doctorForAnswer({ user: { id: 'u-1', name: 'DR. kofi' } }).user?.name).toBe('DR. kofi')
    expect(doctorForAnswer({ user: { id: 'u-1', name: 'Drew Mensah' } }).user?.name).toBe(
      'Dr. Drew Mensah'
    )
  })

  it('a doctor with neither a login nor a specialist has no `user`', () => {
    expect(doctorForAnswer({ user: null, specialist: null }).user).toBeNull()
    expect(doctorForAnswer({}).user).toBeNull()
  })

  it('a blank name is "Unknown", never an empty title', () => {
    expect(doctorForAnswer({ user: { id: 'u-1', name: '' } }).user?.name).toBe('Dr. Unknown')
  })

  it('everything else that was loaded stays on the doctor', () => {
    const doctor = doctorForAnswer({
      id: 'd-1',
      specialty: 'Orthodontics',
      user: null,
      specialist: { name: 'Yaw Asare', user: null },
    })

    expect(doctor).toMatchObject({ id: 'd-1', specialty: 'Orthodontics' })
    expect(doctor.specialist).toEqual({ name: 'Yaw Asare', user: null })
  })
})

describe('the columns a doctor is read with', () => {
  it('are the login’s id and name and the specialist’s name, and nothing the screens do not read', () => {
    expect(DOCTOR_LOGIN_COLUMNS).toEqual({ id: true, name: true })
    expect(DOCTOR_SPECIALIST_COLUMNS).toEqual({ name: true })
    expect(DOCTOR_NAME_RELATIONS).toEqual({
      user: { columns: { id: true, name: true } },
      specialist: {
        columns: { name: true },
        with: { user: { columns: { id: true, name: true } } },
      },
    })
    // The sensitive columns of a specialist or a login are on no list.
    const asking = JSON.stringify(DOCTOR_NAME_RELATIONS)
    for (const column of [
      'tin',
      'payoutMethod',
      'payoutAccountDetails',
      'gcalCalendarId',
      'defaultCommissionRate',
      'withholdingTaxRate',
      'contactEmail',
      'contactPhone',
      'email',
      'phone',
      'roleId',
      'banned',
    ]) {
      expect(asking, column).not.toContain(`"${column}"`)
    }
  })
})

// Task 8.21-C fix round 1: a visit's `confirmationToken` is the bearer credential of the patient's confirm
// link (anyone who holds it can confirm or cancel the visit through the public routes) and no screen reads it,
// yet seven staff answers and the patient app's list carried the whole appointment row. A read leaves it out
// with `APPOINTMENT_ANSWER_COLUMNS`, a row already in hand with `appointmentForAnswer`; `confirmationSentAt`
// stays (the Activities card's "Sent 10:15" reads it).
describe('appointmentForAnswer and APPOINTMENT_ANSWER_COLUMNS', () => {
  const row = {
    id: 'appt-1',
    status: 'scheduled',
    confirmationToken: 'the-bearer-credential',
    confirmationSentAt: '2026-11-24T10:15:00.000Z',
    confirmationResponse: null,
    notes: 'kept',
  }

  it('drops the token from a row in hand and keeps every other key as it was', () => {
    const answered = appointmentForAnswer(row)

    expect(answered).not.toHaveProperty('confirmationToken')
    expect(answered).toEqual({
      id: 'appt-1',
      status: 'scheduled',
      confirmationSentAt: '2026-11-24T10:15:00.000Z',
      confirmationResponse: null,
      notes: 'kept',
    })
    expect(JSON.stringify(answered)).not.toContain('the-bearer-credential')
  })

  it('leaves the row it was given untouched', () => {
    appointmentForAnswer(row)

    expect(row.confirmationToken).toBe('the-bearer-credential')
  })

  it('a row with no token is returned with the same keys', () => {
    expect(appointmentForAnswer({ id: 'a', status: 'x' })).toEqual({ id: 'a', status: 'x' })
  })

  it('a read names the token as the one column to leave out, and nothing else', () => {
    expect(APPOINTMENT_ANSWER_COLUMNS).toEqual({ confirmationToken: false })
  })
})
