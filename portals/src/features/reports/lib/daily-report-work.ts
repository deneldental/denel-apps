/**
 * Has the person put anything into the daily report form that closing its sheet would lose? (P2-147.)
 *
 * The sheet used to call every opened form changed, because the form loads its figures the moment it
 * appears, so a sheet nobody had touched asked "Discard unsaved changes?". Work is what the person typed
 * or chose. What the form starts as is not work: the figures it reads itself, the day (changing it is
 * not work), one empty till row, and the products it fills in from the day's sales cart
 * (`preloadedProducts`). Restock entries and a lab bill's Record are saved by their own calls, so
 * they are not inputs here.
 */

export interface ReportProduct {
  id: string
  quantity: number
}

export interface DailyReportWork {
  /** Why a report for a past day is late. */
  adminNote: string
  /**
   * Whether that box is drawn, and so whether its text would be sent: a report for a past day, by an
   * administrator. A reason typed there and then hidden (the day moved back to today) is not on the form any
   * more and is not sent, so it is not work.
   */
  reasonBoxShown: boolean
  /** Who the clinic owes, asked on a day that spent more than it took. */
  additionalNote: string
  /** The till count: the form starts with one row that has no method and no amount. */
  balances: ReadonlyArray<{ method: string; amount: string }>
  selectedInventory: ReadonlyArray<ReportProduct>
  selectedProducts: ReadonlyArray<ReportProduct>
  /** The products the form itself put in `selectedProducts` from the day's sales cart. */
  preloadedProducts: ReadonlyArray<ReportProduct>
}

const isBlank = (text: string) => text.trim() === ''

/** Product id to quantity, so the order the two lists are in never matters. */
function quantities(products: ReadonlyArray<ReportProduct>): Map<string, number> {
  return new Map(products.map((product) => [product.id, product.quantity]))
}

/** The same products in the same quantities, in any order. */
function sameProducts(a: ReadonlyArray<ReportProduct>, b: ReadonlyArray<ReportProduct>): boolean {
  const left = quantities(a)
  const right = quantities(b)
  if (left.size !== right.size) return false
  for (const [id, quantity] of left) {
    if (right.get(id) !== quantity) return false
  }
  return true
}

export function dailyReportHasWork(form: DailyReportWork): boolean {
  return (
    (form.reasonBoxShown && !isBlank(form.adminNote)) ||
    !isBlank(form.additionalNote) ||
    form.balances.some((row) => row.method !== '' || !isBlank(row.amount)) ||
    form.selectedInventory.length > 0 ||
    !sameProducts(form.selectedProducts, form.preloadedProducts)
  )
}
