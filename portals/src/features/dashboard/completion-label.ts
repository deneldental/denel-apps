/**
 * What the Completed tab says about an activity once it is done (Task 8.22-E-7, P2-225): who it was for and
 * what it was, "Akosua Boateng — LC-000002 · Zirconia crown → Dispatched".
 *
 * The completion row stores this text at the moment it is made (`activity_completions.label`, "display snapshot
 * at completion time"), because nothing else keeps it once the item has left the pending list. The card used to
 * send no label, so a completed row read only "Reminder", with no patient and no job.
 *
 * Returns nothing when there is nothing to say, so no empty label is stored.
 */
export function completionLabel(
  who: string | null | undefined,
  what: string | null | undefined
): string | undefined {
  const name = who?.trim() ?? ''
  const job = what?.trim() ?? ''
  if (name && job) return name === job ? name : `${name} — ${job}`
  return name || job || undefined
}
