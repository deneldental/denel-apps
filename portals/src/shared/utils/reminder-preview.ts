import { clinicDayAndTime, firstNameOf, previewSms, textAudience } from '@denel/utils'

/**
 * A reminder's text as the patient will get it (Task 4.4 fix round 2, review I5): the details a
 * reminder fills — first name, full name, the clinic's name, the date and the time — written out
 * with what the screen knows, a sample for the rest; anything a reminder cannot fill stays as typed,
 * braces and all, as it would on the patient's phone. The date and time are written by
 * `clinicDayAndTime` and the first name by `firstNameOf` (@denel/utils) — the very functions the
 * senders use, so what is previewed is what is sent. Who the text is addressed to comes from
 * `textAudience` as well (Task 8.9): a child's reminder goes to the guardian, so give the child's
 * fields (`isChild`, `guardianName`, `guardianPhone`) and the preview greets the guardian and names
 * the child, as the server does.
 *
 * `appointmentAt` is the patient's next appointment: a patient reminder's `{date}` and `{time}` are
 * that visit, looked up when the reminder is sent (they used to be the moment it was sent). Without
 * one the registry's sample is shown.
 */
export function previewReminder(
  text: string,
  known: {
    clinicName: string
    patientName?: string
    firstName?: string
    isChild?: boolean | null
    guardianName?: string | null
    guardianPhone?: string | null
    appointmentAt?: Date | null
  }
): string {
  const values: Record<string, string> = { clinicName: known.clinicName }
  const patientName = known.patientName?.trim()
  if (patientName) {
    values.patientName = patientName
    Object.assign(
      values,
      textAudience({
        name: patientName,
        isChild: known.isChild,
        guardianName: known.guardianName,
        guardianPhone: known.guardianPhone,
      })
    )
  }
  const firstName = known.firstName?.trim() || (patientName ? firstNameOf(patientName) : '')
  if (firstName) values.firstName = firstName
  if (known.appointmentAt && !Number.isNaN(known.appointmentAt.getTime())) {
    const visit = clinicDayAndTime(known.appointmentAt)
    values.date = visit.date
    values.time = visit.time
  }
  return previewSms(null, text, values)
}
