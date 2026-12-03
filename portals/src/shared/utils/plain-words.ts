/**
 * A stored name in plain words (Task 8.22-D, P2-213 and P2-214).
 *
 * What a record stores for a kind of thing is a slug (`bank_wire`, `lab_work`, `partially_paid`), never
 * something to print. When no display name is configured for it, a screen writes it as a sentence:
 * underscores become spaces and the first letter is a capital. Nothing else is changed, so a name that is
 * already words ("Communications (SMS / Email)") reads as it was typed. The last resort of every label that
 * is looked up (`lookupLabel`, `invoiceStatusLabel`).
 */
export function plainWords(value: string | null | undefined): string {
  const spaced = (value ?? '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
