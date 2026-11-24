/**
 * A visit's, or a blocked time's, doctor as a screen reads him (Task 8.20-C, P2-151).
 *
 * A `doctors` row comes from EITHER a staff login OR a specialist (migration 0047's XOR check). A doctor made by
 * "Add specialist", as both of the clinic's doctors are, has no login of his own: `doctors.userId` is null and his
 * name is on the specialist (and on the specialist's login, when he has one). A read that named the doctor from
 * `doctor.user` alone found nobody for him: the blocked-time list did, and every screen wrote "Doctor" or
 * "Unknown Doctor".
 *
 * So a doctor is read with NAMED columns of his login and of his specialist (a specialist row also holds the TIN,
 * the payout account, the commission and withholding rates and the contact details, a login row the e-mail, phone,
 * role and ban state: no screen reads any of them from these reads), and answered with `user` made one thing by
 * `doctorForAnswer`: the login's own `{ id, name }`, else the specialist's login's, else the specialist's own
 * name (`id: null`: no login), the name carrying "Dr." once (`withDoctorTitle`).
 *
 * The two appointment reads (`GET /api/appointments`, `GET /api/appointments/:id`) and the blocked-time list
 * (`GET /api/doctors/unavailability`) all use this file: one set of columns, one answer. The appointment reads
 * used to load `doctor: { with: { user: true, specialist: { with: { user: true } } } }` (Task 8.18, fix round 1),
 * so every `appointments:read` holder was sent, for every specialist-made doctor, a whole `specialists` row
 * and a whole `user` row, and the Overview's action items call the list on every receptionist and administrator
 * page load. The lists below are explicit, so a column added to either table later is not sent by default; they
 * hold exactly what the screens read (`tests/routes/appointments-reads-named-columns.test.ts`,
 * `tests/unit/appointment-doctor.test.ts`), and a column goes on one only with a screen that shows it:
 *
 *   doctor.user              `id`    the Team app matches its signed-in user (`doctor.user.id === user.id`)
 *                            `name`  every screen: the portal's calendar, lists, detail and action dialogs,
 *                                    the Team app's pages, the reports app's table
 *   doctor.specialist        `name`  no screen reads it as it is: `doctorForAnswer` builds `doctor.user` from it
 *                                    for a doctor made by Add specialist, who has no login of his own
 *   doctor.specialist.user   `id`, `name`  the same, for a specialist who has a login
 *
 * No screen reads `doctor.user.email` or `.phone`, so the `user` built for a specialist-made doctor is `{ id, name }`
 * too. The appointment reads leave the `patient` row and the `doctors` row (specialty, licence number, bio, contact
 * number; the detail dialog shows the specialty) as they are; the blocked-time list takes only the `doctors` row's id.
 */
import { withDoctorTitle } from './doctor-name'

/** What the screens read of a doctor's login (and of a specialist's login): the Team app matches `id`, all show `name`. */
export const DOCTOR_LOGIN_COLUMNS = { id: true, name: true } as const

/** What is read of a specialist: his name, which names a doctor who has no login. */
export const DOCTOR_SPECIALIST_COLUMNS = { name: true } as const

/** The relations a read loads for a doctor: named columns of his login and of his specialist (and its login). */
export const DOCTOR_NAME_RELATIONS = {
  user: { columns: DOCTOR_LOGIN_COLUMNS },
  specialist: {
    columns: DOCTOR_SPECIALIST_COLUMNS,
    with: { user: { columns: DOCTOR_LOGIN_COLUMNS } },
  },
} as const

type DoctorLogin = { id: string | null; name: string }
type LoadedDoctor = {
  user?: { id: string; name: string } | null
  specialist?: { name: string; user?: { id: string; name: string } | null } | null
}

/**
 * A doctor as a read answers him. A doctor is a staff login OR a specialist, so `user` is normalised: the
 * login's own `{ id, name }`, else the specialist's login's, else the specialist's own name (`id: null`: no
 * login). The name carries the title once (`withDoctorTitle`). Everything else that was loaded stays.
 */
export function doctorForAnswer<D extends LoadedDoctor>(
  doctor: D
): Omit<D, 'user'> & { user: DoctorLogin | null } {
  let login: DoctorLogin | null = doctor.user ?? null
  if (!login && doctor.specialist) {
    const s = doctor.specialist
    login = s.user ? { id: s.user.id, name: s.user.name ?? s.name } : { id: null, name: s.name }
  }
  return {
    ...doctor,
    user: login ? { ...login, name: withDoctorTitle(login.name || 'Unknown') } : null,
  }
}

/**
 * What a read of a visit leaves out of its answer (Task 8.21-C fix round 1): a visit's `confirmationToken` is the
 * bearer credential of the patient's confirm link (`/c/:token`: whoever holds it can confirm or cancel the visit
 * through the public routes), and no screen reads it, yet the staff reads answered the whole appointment row.
 * Drizzle's `columns: { x: false }` leaves one column out and keeps every other. `confirmationSentAt` stays: the
 * Activities card marks a visit "Sent 10:15" from it.
 */
export const APPOINTMENT_ANSWER_COLUMNS = { confirmationToken: false } as const

/** A visit row already in hand (from `.returning()`), as an answer sends it: without the confirm link's token. */
export function appointmentForAnswer<A extends object>(row: A): Omit<A, 'confirmationToken'> {
  const { confirmationToken: _token, ...rest } = row as A & { confirmationToken?: unknown }
  return rest
}
