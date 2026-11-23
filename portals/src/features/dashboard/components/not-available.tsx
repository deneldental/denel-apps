/**
 * What a stat card on the Overview says for a figure the page could not read (the server refused the
 * person, failed, or could not be reached). It is never a zero ("0 patients", "GH₵0") and never the dots
 * that hide a real amount: a figure nobody could read is not a figure that is small or hidden.
 */
export const NOT_AVAILABLE_TEXT = 'Not available to you'

export function NotAvailable() {
  return <span className="text-base font-medium text-muted-foreground">{NOT_AVAILABLE_TEXT}</span>
}
