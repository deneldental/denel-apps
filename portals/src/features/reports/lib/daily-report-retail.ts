/**
 * The retail takings the daily report's till must include (Task 8.21-D2, P2-176).
 *
 * A retail sale puts cash in the drawer with no payment behind it, so the report's till is the day's payments,
 * less the refunds paid out of it, less the expenses, PLUS the retail the report sells. The server works the
 * retail out itself (each line at the item's own price, plus the totals of the legacy draft sales the report
 * finalises) and refuses a count that differs; these are the browser's matching pieces. Every amount is whole
 * pesewas, as the server's: they are added, never converted to cedis.
 */

/** A product as the live product list gives it: its price in pesewas (null when it has none). */
export type PricedProduct = { id: string; price: number | null }

/** One line of the report's "Products sold": a product and how many items. */
export type ReportLine = { id: string; quantity: number }

/**
 * The retail takings, or why they cannot be worked out. A figure that could not be read is never zero:
 *  - `prices-unread`: a line has to be priced and the product list has not been read;
 *  - `no-longer-sold`: the list does not hold a product a line names (the server refuses such a report).
 */
export type RetailTakings =
  | { status: 'ready'; amount: number }
  | { status: 'prices-unread' }
  | { status: 'no-longer-sold'; productIds: string[] }

/**
 * The lines the report sends: the picked ones, less any product a legacy draft sale of the day already
 * covers (the server takes stock for the draft and for every line, so a product would be taken twice).
 */
export function linesToSend(
  selected: ReportLine[],
  coveredByDrafts: ReadonlySet<string>
): ReportLine[] {
  return selected.filter((line) => !coveredByDrafts.has(line.id))
}

/**
 * What the lines sell for at the live product list's prices, plus the totals of the legacy draft sales.
 * With no line to price the takings are the drafts' (each carries its own total), whether or not the list has
 * been read: nothing is missing then.
 */
export function retailTakings(input: {
  lines: ReportLine[]
  products: PricedProduct[] | undefined
  draftTotals: number[]
}): RetailTakings {
  const { lines, products, draftTotals } = input
  const drafts = draftTotals.reduce((sum, total) => sum + total, 0)
  if (lines.length === 0) return { status: 'ready', amount: drafts }
  if (!products) return { status: 'prices-unread' }

  const priceOf = new Map(products.map((p) => [p.id, p.price ?? 0]))
  const gone = lines.filter((line) => !priceOf.has(line.id)).map((line) => line.id)
  if (gone.length > 0) return { status: 'no-longer-sold', productIds: gone }

  const lineTotal = lines.reduce(
    (sum, line) => sum + (priceOf.get(line.id) ?? 0) * line.quantity,
    0
  )
  return { status: 'ready', amount: lineTotal + drafts }
}

/**
 * The part of today's sales draft that goes to the report: every line while the product list has not been
 * read (nothing says one is gone), and once it has, only the lines whose product it still holds.
 */
export function cartLinesForReport(
  items: Array<{ productId: string; quantity: number }>,
  products: PricedProduct[] | undefined
): ReportLine[] {
  const listed = products ? new Set(products.map((p) => p.id)) : null
  return items
    .filter((item) => !listed || listed.has(item.productId))
    .map((item) => ({ id: item.productId, quantity: item.quantity }))
}
