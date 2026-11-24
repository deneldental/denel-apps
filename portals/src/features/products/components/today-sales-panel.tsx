import { format } from 'date-fns'
import { ClipboardList, Minus, Plus, Receipt, Trash2 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import {
  canAddAnother,
  NOT_ENOUGH_STOCK_MESSAGE,
  todaySalesCart,
  useTodaySalesCart,
} from '@/features/products/hooks/use-today-sales-cart'
import type { Product } from '@/features/products/pages/columns'
import { Button } from '@/shared/components/ui/button'
import { formatCurrency } from '@/shared/utils/currency'

const fmt = formatCurrency

interface TodaySalesPanelProps {
  /**
   * The live product list: every line is priced from it, and a line it no longer holds is flagged. `null` is a
   * list that has NOT been read (the read failed): that is not "no products", so no line is called no longer sold.
   */
  products: Product[] | null
  disabled?: boolean
}

export function TodaySalesPanel({ products, disabled = false }: TodaySalesPanelProps) {
  const cart = useTodaySalesCart()
  const navigate = useNavigate()

  // A line is priced from the product list as it is now, never from the price copied when it was added. A
  // product the list no longer holds keeps that copy so the line can still say what it was, but it is flagged,
  // and it is left out of the total and of what goes to the daily report.
  const listRead = products !== null
  const byId = new Map((products ?? []).map((p) => [p.id, p]))
  const lines = cart.items.map((item) => {
    const product = byId.get(item.productId) ?? null
    return { item, product, unitPrice: product ? (product.price ?? 0) : item.unitPrice }
  })
  const sellable = lines.filter((line) => line.product !== null)
  const totalSales = sellable.reduce((s, line) => s + line.unitPrice * line.item.quantity, 0)
  // With no list nothing can be priced or called sold: the counts are the draft's own, the total is not worked out.
  const counted = listRead ? sellable : lines
  const totalUnits = counted.reduce((s, line) => s + line.item.quantity, 0)

  const addOne = (item: (typeof cart.items)[number], product: Product | null) => {
    if (!product) return
    if (!canAddAnother(item.quantity, product.stockQuantity || 0)) {
      toast.error(NOT_ENOUGH_STOCK_MESSAGE)
      return
    }
    todaySalesCart.add({
      productId: item.productId,
      name: product.name,
      unitPrice: product.price ?? 0,
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col rounded-lg border border-border bg-card">
      <div className="shrink-0 border-b border-border px-4 pt-3 pb-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Today</p>
        <p className="text-base font-semibold leading-tight">
          {format(new Date(), 'MMMM d, yyyy')}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {counted.length} {counted.length === 1 ? 'item' : 'items'} · {totalUnits}{' '}
          {totalUnits === 1 ? 'unit' : 'units'}
        </p>
      </div>

      <div className="flex-1 min-h-0 divide-y divide-border overflow-y-auto">
        {cart.items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
            <Receipt className="h-8 w-8 text-muted-foreground/30" />
            <p className="text-sm text-muted-foreground">No sales yet today</p>
            <p className="text-xs text-muted-foreground/60">
              Click “Add to Sales” on a product to start.
            </p>
          </div>
        ) : (
          lines.map(({ item, product, unitPrice }) => (
            <div key={item.productId} className="flex items-center gap-2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{item.name}</p>
                <p className="text-xs text-muted-foreground">
                  {fmt(unitPrice)} × {item.quantity}
                  {product && (
                    <>
                      {' · '}
                      <span className="font-medium text-foreground">
                        {fmt(unitPrice * item.quantity)}
                      </span>
                    </>
                  )}
                </p>
                {!product && (
                  <p className="text-xs text-destructive-text">
                    {listRead
                      ? 'No longer sold. It is left out of the report.'
                      : 'The product list could not be loaded.'}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() => todaySalesCart.decrement(item.productId)}
                  disabled={disabled}
                  title={item.quantity <= 1 ? 'Remove' : 'Decrease'}
                  aria-label={item.quantity <= 1 ? 'Remove' : 'Decrease'}
                >
                  {item.quantity <= 1 ? (
                    <Trash2 className="h-3.5 w-3.5 text-destructive" />
                  ) : (
                    <Minus className="h-3.5 w-3.5" />
                  )}
                </Button>
                <span className="w-6 text-center text-sm font-medium tabular-nums">
                  {item.quantity}
                </span>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() => addOne(item, product)}
                  disabled={disabled || !product}
                  title="Increase"
                  aria-label="Add"
                >
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="shrink-0 space-y-3 border-t border-border bg-muted/30 px-4 py-3">
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Total</span>
          <span className="text-base font-semibold">{listRead ? fmt(totalSales) : '—'}</span>
        </div>
        <Button
          className="w-full"
          size="sm"
          onClick={() => navigate('/reports?openReport=1')}
          disabled={disabled || sellable.length === 0}
        >
          <ClipboardList className="mr-2 h-4 w-4" />
          Add to Daily Report
        </Button>
        <p className="text-[11px] leading-tight text-muted-foreground">
          These items are saved on this device only. They are written to the database when the daily
          report is submitted.
        </p>
      </div>
    </div>
  )
}
