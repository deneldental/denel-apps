/**
 * csv-amount.ts — the ONE strict reader of the Amount cell of a CSV file the clinic imports.
 *
 * Three doors read such a cell: Financial Records' import (`routes/financials.ts`) and Ledger Adjustments'
 * two (`/expense-bulk` and `/payment-bulk`). The files are human-facing CEDIS, and many come out of
 * spreadsheets, where "1,234.50" is normal. `parseFloat` stops at the first character that is not part of a
 * number, so it turned that cell into 1, "12 GHS" into 12 and "1.234,50" into 1.234: an amount that is
 * silently wrong, which is the worst kind. This reads the whole cell or nothing.
 *
 * A cell is an amount when, trimmed, it is
 *   - digits with at most two decimals:        `500`, `500.00`, `12.5`, `0`
 *   - a bare decimal of one or two digits:     `.5`, `.50`
 *   - or digits grouped by Anglo thousands commas, with at most two decimals: `1,234`, `1,234.50`
 * and anything else is not: a letter or a currency word anywhere (`12 GHS`, `GH₵12`, `1e3`), a sign
 * (`-5`, `+5`), a European `1.234,50`, a space inside (`1 234`), more than two decimals (`12.345`), a
 * misplaced comma (`1,23`), an empty cell. The caller lists such a row and leaves it out; this never throws.
 *
 * A valid cell becomes whole PESEWAS with `Math.round(cedis * 100)` (19.99 * 100 is 1998.9999999999998 in
 * floating point: it is rounded, never truncated). A zero is a valid cell and comes back as 0: whether a
 * door takes it is the door's own rule (Financial Records always has, Ledger Adjustments never did). The
 * size is not judged either (`MAX_PAYMENT_AMOUNT` is the door's check), except that a cell too large for a
 * number to hold is no amount.
 */

const PLAIN = /^\d+(\.\d{1,2})?$/
const BARE_DECIMAL = /^\.\d{1,2}$/
const WITH_THOUSANDS = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/

/** The cell as whole pesewas, or null when the cell is not a plain amount of cedis. */
export function csvAmountToPesewas(cell: unknown): number | null {
  if (typeof cell !== 'string') return null
  const text = cell.trim()
  if (!PLAIN.test(text) && !BARE_DECIMAL.test(text) && !WITH_THOUSANDS.test(text)) return null
  const pesewas = Math.round(Number(text.replace(/,/g, '')) * 100)
  return Number.isFinite(pesewas) ? pesewas : null
}
