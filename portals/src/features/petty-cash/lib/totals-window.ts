/**
 * Which rows the Petty Cash tab's "Total spent" counts, in words (Task 8.22-D, P2-216, and its fix round).
 *
 * The card adds up the rows the table below lists, and the From, To and Status filters decide what it lists:
 * with none set, every petty row there is. The box balance beside it counts only what was spent since the
 * box's own start date, and leaves out the rows a manager FLAGGED, so the two figures count different windows.
 * The card names its window so a reader sees that: "all dates", "from 01 Nov 26", "up to 30 Oct 26",
 * "01 Nov 26 to 30 Nov 26". With no review status chosen it adds ", flagged included" (the card counts flagged
 * rows, the box balance does not); with one chosen it names it instead, ", flagged only", ", pending only".
 * `formatDay` writes a date the way the page does.
 */
export function pettyTotalsWindow(
  filters: { from: string; to: string; status: string },
  formatDay: (isoDay: string) => string
): string {
  const { from, to, status } = filters
  const dates =
    from && to
      ? `${formatDay(from)} to ${formatDay(to)}`
      : from
        ? `from ${formatDay(from)}`
        : to
          ? `up to ${formatDay(to)}`
          : 'all dates'
  return status && status !== 'all' ? `${dates}, ${status} only` : `${dates}, flagged included`
}
