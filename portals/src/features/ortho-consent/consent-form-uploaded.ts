/**
 * Whether a patient's consent form was uploaded (Task 8.22-F, P2-233): the row is Signed AND holds the address of
 * its scan. Only then is there an upload to date. An Unsigned row can still carry a date (the row's own), which
 * looked like an upload that had not happened; and a Signed row with an empty link is one an older upload left
 * behind, whose page already says it has no form.
 */
export function consentFormUploaded(form: {
  status: string
  consentFormUrl: string | null | undefined
}): boolean {
  return form.status === 'signed' && !!form.consentFormUrl?.trim()
}
