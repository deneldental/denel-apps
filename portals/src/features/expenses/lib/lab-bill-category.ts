/**
 * The expense category a lab bill would be typed into, and who may pick it (Task 8.11, P2-65).
 *
 * A lab bill is paid from "Lab bills to pay" on the daily report, which books the cost once and clears
 * the case. An expense typed in the `lab_work` category would expense the cost a second time, so the
 * server refuses it, and the Add expense sheet does not offer the category. The Edit sheet offers it only
 * for an expense that already has it (the one the Record button made), so it can be left alone.
 *
 * The category is told apart by the lookup row's NAME, never by what the row is called on screen. The
 * match ignores capitals and surrounding spaces, as the server's does (`isLabWorkCategory`, backend).
 */
export const LAB_WORK_CATEGORY = 'lab_work'

export function isLabWorkCategory(name: string | null | undefined): boolean {
  return (name ?? '').trim().toLowerCase() === LAB_WORK_CATEGORY
}

/**
 * The categories a sheet offers: the lookup's rows without `lab_work`, unless the expense being edited
 * already holds it (`current`).
 */
export function expenseCategoryChoices<T extends { name: string }>(
  rows: readonly T[],
  current?: string | null
): T[] {
  return rows.filter((row) => !isLabWorkCategory(row.name) || isLabWorkCategory(current))
}
