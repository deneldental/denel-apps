/**
 * Whether a patient's consent form was uploaded (Task 8.22-F, P2-233): the row is Signed AND holds the address of
 * its scan. Only then is there an upload to date. An Unsigned row can still carry a date (the row's own), which
 * looked like an upload that had not happened; and a Signed row with an empty link is one an older upload left
 * behind (see signedWithoutScan below).
 */
export function consentFormUploaded(form: {
  status: string
  consentFormUrl: string | null | undefined
}): boolean {
  return form.status === 'signed' && !!form.consentFormUrl?.trim()
}

/**
 * A Signed row that holds no scan (an older upload, made before the scan's address was stored, left such rows). It
 * used to read "Signed" in the list while its page said "No Consent Form Uploaded": the owner decided on 2026-12-03
 * that the screens say it plainly (P2-287): "Signed, no scan" in the list and on the page, and the page says no scan
 * is stored.
 */
export function signedWithoutScan(form: {
  status: string
  consentFormUrl: string | null | undefined
}): boolean {
  return form.status === 'signed' && !form.consentFormUrl?.trim()
}

/** The words of a form's status badge: Signed (scan stored), Signed, no scan, or Unsigned. */
export function consentStatusLabel(form: {
  status: string
  consentFormUrl: string | null | undefined
}): string {
  if (signedWithoutScan(form)) return 'Signed, no scan'
  return form.status === 'signed' ? 'Signed' : 'Unsigned'
}

/** The badge's own look: green for a stored scan, amber for no scan, grey for Unsigned. */
export function consentStatusBadgeClass(form: {
  status: string
  consentFormUrl: string | null | undefined
}): string {
  if (signedWithoutScan(form)) return 'bg-amber-100 text-amber-900 hover:bg-amber-100'
  return form.status === 'signed' ? 'bg-green-500' : ''
}
