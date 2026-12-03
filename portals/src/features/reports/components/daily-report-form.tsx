import { isArrivedAppointmentStatus } from '@denel/utils'
import { FlaskConical, PackagePlus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useTodaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import {
  cartLinesForReport,
  linesToSend,
  type PricedProduct,
  type RetailTakings,
  retailTakings,
} from '@/features/reports/lib/daily-report-retail'
import { dailyReportHasWork, type ReportProduct } from '@/features/reports/lib/daily-report-work'
import { getAppointments } from '@/lib/actions/appointments'
import { getExpenses } from '@/lib/actions/expenses'
import {
  clearLabExpense,
  getLabExpenseReadyCases,
  type LabExpenseReadyCase,
} from '@/lib/actions/labs'
import { getPatients } from '@/lib/actions/patients'
import { getProducts } from '@/lib/actions/products'
import {
  type DailyExpenseTotal,
  type DailyPayments,
  getDailyExpenseTotal,
  getDailyPayments,
  getRestockDrafts,
  type RestockDraft,
  removeRestockDraft,
} from '@/lib/actions/reports'
import { getSales } from '@/lib/actions/sales'
import { useCan } from '@/lib/permissions-context'
import { useApiMutation, useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { PaymentMethodSelect } from '@/shared/components/payment-method-select'
import { Button } from '@/shared/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/components/ui/card'
import { Input } from '@/shared/components/ui/input'
import { InventoryMultiSelect } from '@/shared/components/ui/inventory-multiselect'
import { Label } from '@/shared/components/ui/label'
import { ProductsMultiSelect } from '@/shared/components/ui/products-multiselect'
import { Textarea } from '@/shared/components/ui/textarea'
import { useExpenseCategoryLabel, usePaymentMethodLabel } from '@/shared/hooks/use-lookup-label'
import { surfaceApiError } from '@/shared/lib/api-error'
import { isSameLocalDay, localDateISO, parseLocalDate } from '@/shared/lib/dates'
import { centsToInput, formatCurrency, inputToCents } from '@/shared/utils/currency'

type BalanceEntry = {
  id: string
  method: string
  amount: string
}

// Local query keys — none of these resources have a matching group in
// `query-keys.ts` shaped for an unfiltered/date-scoped read.
const SALES_KEY = ['sales', 'list'] as const
const dailyExpenseTotalKey = (date: string) => ['reports', 'daily-expense-total', date] as const
const dailyPaymentsKey = (date: string) => ['reports', 'daily-payments', date] as const
const restockDraftsKey = (date: string) => ['reports', 'restock-drafts', date] as const
// Shares the `labs` prefix so a `queryKeys.labs.all` invalidation elsewhere
// (e.g. after a lab-case status change) also refreshes this list.
const LAB_EXPENSE_READY_CASES_KEY = ['labs', 'expense-ready-cases'] as const

/** The server's own sentence for a report that sells a product the clinic no longer sells (`POST /api/reports`, 400). */
const NO_LONGER_SOLD_MESSAGE =
  'A product in this report is no longer sold. Remove it and submit again.'

export function DailyReportForm({
  submittedBy,
  onSubmit,
  isSubmitting = false,
  isAdmin = false,
  onDirtyChange,
}: {
  submittedBy: string
  onSubmit?: (payload: {
    reportDate: Date
    checkedInCount: number
    newPatientsCount: number
    totalPayments: number
    totalExpenses: number
    balances: Array<{ method: string; amount: number }>
    inventoryUsed: Array<{ id: string; quantity: number }>
    productsSold: Array<{ id: string; quantity: number }>
    restockedItems: Array<{
      inventoryId: string | null
      inventoryType: string
      name: string
      quantityAdded: number
      location: string | null
    }>
    saleIds?: string[]
    additionalNote?: string
    isMissedReport?: boolean
    adminNote?: string
  }) => void
  isSubmitting?: boolean
  /** When true, allows submitting a report for a past date with an adminNote. */
  isAdmin?: boolean
  /**
   * Told, on mount and whenever it changes, whether the person has put anything in that leaving would
   * lose: what they typed or chose, not what the form starts as (`dailyReportHasWork`). The sheet asks
   * "Discard unsaved changes?" from it.
   */
  onDirtyChange?: (hasWork: boolean) => void
}) {
  const [selectedDate, setSelectedDate] = useState(localDateISO())
  const [adminNote, setAdminNote] = useState('')
  interface Expense {
    id: string
    amount: number
    date?: Date | string
    createdAt?: Date | string
    category?: string
    paymentMethod?: string | null
    description?: string | null
    [key: string]: unknown
  }
  interface Patient {
    id: string
    name: string
    createdAt: Date | string
    [key: string]: unknown
  }
  interface Appointment {
    id: string
    date: Date | string
    status?: string
    [key: string]: unknown
  }
  interface SaleItem {
    sale: {
      id: string
      /** The product the sale is of (`sales.itemId`: a sale row has no `productId`). */
      itemId?: string
      status?: string
      saleDate: string | Date
      quantity: number
      totalAmount: number
    }
    product: { name: string } | null
  }
  // Drives only the itemised list below — the total is fetched separately.
  const canReadExpenses = useCan('expenses', 'read')

  // The day's money received, from the books (GET /api/reports/daily-payments): the same definition
  // as the digest and the dashboards, for the day picked here and not for the first 100 payments the
  // browser can list. `null` while it is loading and after it failed, so a failed load is never read
  // as "no payments" or GHS 0.00.
  const dailyPaymentsQuery = useApiQuery<DailyPayments>(dailyPaymentsKey(selectedDate), () =>
    getDailyPayments(selectedDate)
  )
  const dailyPayments = dailyPaymentsQuery.data ?? null
  useEffect(() => {
    if (dailyPaymentsQuery.isError) {
      surfaceApiError({ error: dailyPaymentsQuery.error?.message }, 'Failed to load payments')
    }
  }, [dailyPaymentsQuery.isError, dailyPaymentsQuery.error])

  // Skipped entirely without `expenses:read` — firing it would 403 and log a
  // console error for a list this role is never shown. The total comes from
  // the aggregate endpoint instead.
  const expensesQuery = useApiQuery<Expense[]>(queryKeys.expenses.list(), () => getExpenses(), {
    enabled: canReadExpenses,
  })
  const expenses = expensesQuery.data ?? []
  // An expense's category and method as the clinic names them (the lookups the expense forms read), never the
  // stored slug ("Lab Work", "Mobile Money", not "Lab_work", "mobile_money"). Read only once there is an
  // expense to name.
  const categoryLabel = useExpenseCategoryLabel({ enabled: expenses.length > 0 })
  const methodLabel = usePaymentMethodLabel({ enabled: expenses.length > 0 })

  const patientsQuery = useApiQuery<Patient[]>(queryKeys.patients.list(), () => getPatients())
  const patients = patientsQuery.data ?? []
  useEffect(() => {
    if (patientsQuery.isError) {
      surfaceApiError({ error: patientsQuery.error?.message }, 'Failed to load patients')
    }
  }, [patientsQuery.isError, patientsQuery.error])

  const appointmentsQuery = useApiQuery<Appointment[]>(queryKeys.appointments.list(), () =>
    getAppointments()
  )
  const appointments = appointmentsQuery.data ?? []
  useEffect(() => {
    if (appointmentsQuery.isError) {
      surfaceApiError({ error: appointmentsQuery.error?.message }, 'Failed to load appointments')
    }
  }, [appointmentsQuery.isError, appointmentsQuery.error])

  const salesQuery = useApiQuery<SaleItem[]>(SALES_KEY, () => getSales())
  const allSales = salesQuery.data ?? []
  useEffect(() => {
    if (salesQuery.isError) {
      surfaceApiError({ error: salesQuery.error?.message }, 'Failed to load sales')
    }
  }, [salesQuery.isError, salesQuery.error])

  // The live product list. The retail a report sells is priced from it (the server prices every line at the
  // item's own price), and a product it no longer holds is a line the server refuses. Asked only of a role
  // that can read products: asking would 403 for the others, who have no products to sell either.
  const canReadProducts = useCan('products', 'read')
  const productsQuery = useApiQuery<PricedProduct[]>(
    queryKeys.products.list(),
    () => getProducts(),
    { enabled: canReadProducts }
  )
  const products = productsQuery.data
  // The list has been READ, or this role is not asked. A list that could not be read has not settled: the
  // draft's lines wait for it (the retail stays unread and Submit off) instead of being handed over, or
  // dropped, against a list nobody read.
  const productsSettled = !canReadProducts || products !== undefined
  useEffect(() => {
    // Only for a role that is asked: the picker shares this query, and its 403 for another role is not news.
    if (canReadProducts && productsQuery.isError) {
      surfaceApiError({ error: productsQuery.error?.message }, 'Failed to load the product prices')
    }
  }, [canReadProducts, productsQuery.isError, productsQuery.error])

  // Day's expense total from the server. `null` while loading / on failure, so
  // a failed fetch never silently reads as GHS 0.00.
  const dailyExpenseTotalQuery = useApiQuery<DailyExpenseTotal>(
    dailyExpenseTotalKey(selectedDate),
    () => getDailyExpenseTotal(selectedDate)
  )
  const dailyExpenseTotal = dailyExpenseTotalQuery.data?.totalExpenses ?? null
  useEffect(() => {
    if (dailyExpenseTotalQuery.isError) {
      surfaceApiError(
        { error: dailyExpenseTotalQuery.error?.message },
        'Failed to load the expense total'
      )
    }
  }, [dailyExpenseTotalQuery.isError, dailyExpenseTotalQuery.error])

  const restockDraftsQuery = useApiQuery<RestockDraft[]>(restockDraftsKey(selectedDate), () =>
    getRestockDrafts(selectedDate)
  )
  const restockDrafts = restockDraftsQuery.data ?? []

  // The lab bills are shown only to a role that can read labs (asking would 403 for the others).
  const canReadLabs = useCan('labs', 'read')
  const labReadyCasesQuery = useApiQuery<LabExpenseReadyCase[]>(
    LAB_EXPENSE_READY_CASES_KEY,
    () => getLabExpenseReadyCases(),
    { enabled: canReadLabs }
  )
  const labReadyCases = labReadyCasesQuery.data ?? []
  // The list is informational (nothing waits on it), but a list that could not be read is not "none".
  const labBillsUnread = labReadyCasesQuery.isError
  const labBillsLoading = !labBillsUnread && labReadyCasesQuery.data === undefined

  const removeRestockMutation = useApiMutation<void, string>(removeRestockDraft, {
    invalidates: [restockDraftsKey(selectedDate)],
    onSuccess: () => toast.success('Restock entry removed'),
    onError: (err) => toast.error(err.message || 'Failed to remove restock'),
  })

  const clearLabExpenseMutation = useApiMutation(
    (vars: { caseId: string; amount: number; paymentMethod: string }) =>
      clearLabExpense(vars.caseId, { amount: vars.amount, paymentMethod: vars.paymentMethod }),
    {
      invalidates: [
        LAB_EXPENSE_READY_CASES_KEY,
        dailyExpenseTotalKey(selectedDate),
        ...(canReadExpenses ? [queryKeys.expenses.list()] : []),
      ],
      onSuccess: () => toast.success('Lab expense recorded'),
      onError: (err) => toast.error(err.message || 'Failed to clear lab expense'),
    }
  )

  const [balances, setBalances] = useState<BalanceEntry[]>([
    { id: 'balance-1', method: '', amount: '' },
  ])
  const [selectedInventory, setSelectedInventory] = useState<
    Array<{ id: string; quantity: number }>
  >([])
  const [selectedProducts, setSelectedProducts] = useState<Array<{ id: string; quantity: number }>>(
    []
  )
  const todaySalesCart = useTodaySalesCart()
  const [additionalNote, setAdditionalNote] = useState('')
  // What the form itself put in `selectedProducts` from the sales cart: where it starts, not the person's work.
  const [preloadedProducts, setPreloadedProducts] = useState<ReportProduct[]>([])

  // Pre-fill productsSold from the on-device today-sales cart whenever the
  // report's date is today. Cart entries take precedence over manual selections
  // for the same product id so the totals reflect what the user collected on
  // the Products page. A product the live list no longer holds is not handed over (the Products page
  // flags it "No longer sold"), so the hand-over waits for the list to be READ: against a list that failed it
  // would hand every line over unchecked or, worse, drop them.
  // Until it has been done, the retail is not worked out (`cartWaitsForHandOver` below): a report must never
  // be made, and the draft emptied, before the lines the draft holds are in it.
  // The draft is TODAY's (P2-215): a report for any other date takes none of it, so when the date leaves the
  // cart's day the lines the hand-over put in are taken back out (what the person picked by hand stays), and
  // moving back to the cart's day hands them over again.
  const [cartHandedOver, setCartHandedOver] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the list first settles (`productsSettled`), not on every refetch of it: a refetch must not put the cart's quantities back over what the person has changed since
  useEffect(() => {
    if (selectedDate !== todaySalesCart.date) {
      if (preloadedProducts.length > 0) {
        const handedOverIds = new Set(preloadedProducts.map((line) => line.id))
        setSelectedProducts((prev) => prev.filter((line) => !handedOverIds.has(line.id)))
        setPreloadedProducts([])
      }
      setCartHandedOver(false)
      return
    }
    if (!productsSettled) return
    const handedOver = cartLinesForReport(todaySalesCart.items, products)
    if (handedOver.length > 0) {
      setPreloadedProducts(handedOver)
      setSelectedProducts((prev) => {
        const byId = new Map(prev.map((p) => [p.id, p.quantity]))
        for (const line of handedOver) {
          byId.set(line.id, line.quantity)
        }
        return Array.from(byId.entries()).map(([id, quantity]) => ({ id, quantity }))
      })
    }
    setCartHandedOver(true)
  }, [selectedDate, todaySalesCart, productsSettled])
  const cartWaitsForHandOver =
    selectedDate === todaySalesCart.date && todaySalesCart.items.length > 0 && !cartHandedOver

  // Is this report being submitted for a past date?
  const isMissedReport = useMemo(() => {
    const today = localDateISO()
    return selectedDate < today
  }, [selectedDate])

  // Whether the person has put anything in that leaving would lose (P2-147): the sheet asks "Discard
  // unsaved changes?" only then. The day, the figures read from the server, the products the cart put in
  // and the rows saved by their own calls (restocks, a lab bill's Record) are not work. The late-report
  // reason is work only while its box is drawn and its text would be sent (a past day, an administrator).
  const hasWork = dailyReportHasWork({
    adminNote,
    reasonBoxShown: isMissedReport && isAdmin,
    additionalNote,
    balances,
    selectedInventory,
    selectedProducts,
    preloadedProducts,
  })
  useEffect(() => {
    onDirtyChange?.(hasWork)
  }, [hasWork, onDirtyChange])

  function handleRemoveRestock(id: string) {
    removeRestockMutation.mutate(id)
  }

  function handleClearLabExpense(caseId: string, amount: number, paymentMethod: string) {
    clearLabExpenseMutation.mutate({ caseId, amount, paymentMethod })
  }

  const dailyDraftSales = useMemo(() => {
    const target = parseLocalDate(selectedDate)
    return allSales.filter((s) => {
      const saleDate = new Date(s.sale.saleDate)
      return isSameLocalDay(saleDate, target) && (s.sale.status === 'draft' || !s.sale.status)
    })
  }, [allSales, selectedDate])

  const dailyExpenses = useMemo(() => {
    const target = parseLocalDate(selectedDate)
    return expenses.filter((expense) => {
      const expenseDate = new Date(expense.date || expense.createdAt || new Date())
      return isSameLocalDay(expenseDate, target)
    })
  }, [expenses, selectedDate])

  const dailyNewPatients = useMemo(() => {
    const target = parseLocalDate(selectedDate)
    return patients.filter((patient) => {
      const createdAt = new Date(patient.createdAt)
      return isSameLocalDay(createdAt, target)
    })
  }, [patients, selectedDate])

  // The patients who ARRIVED that day (checked in, in the chair, or done): the same definition as the
  // Overview's "checked in" (`@denel/utils` appointment-day-statuses). It used to count completed visits
  // only, so a day whose patients were still in the clinic read 0.
  const dailyCheckedInPatients = useMemo(() => {
    const target = parseLocalDate(selectedDate)
    return appointments.filter((appointment) => {
      if (!isArrivedAppointmentStatus(appointment.status ?? '')) return false
      const appointmentDate = new Date(appointment.date)
      return isSameLocalDay(appointmentDate, target)
    })
  }, [appointments, selectedDate])

  // Authoritative expense total for the selected day, from an aggregate endpoint
  // gated on `reports:create`. Reception has no `expenses:read`, so summing
  // `dailyExpenses` locally would silently yield 0 for them and overstate the
  // balance. The itemised list below is best-effort and stays empty for roles
  // that cannot read individual expenses.
  const totalExpenses = dailyExpenseTotal ?? 0

  // What the report sells: the picked lines (less any product a legacy draft sale of the day already
  // covers: the server takes stock for both) at the live product list's prices, plus the draft sales' own
  // totals. A retail sale puts cash in the drawer with no payment behind it, so it is part of the till
  // (Task 8.21-D2, P2-176); the server works it out from the lines the same way and refuses a count that
  // differs.
  const draftItemIds = new Set(
    dailyDraftSales.map((s) => s.sale.itemId).filter((id): id is string => id != null)
  )
  const linesForReport = linesToSend(selectedProducts, draftItemIds)
  const retail: RetailTakings = cartWaitsForHandOver
    ? { status: 'prices-unread' }
    : retailTakings({
        lines: linesForReport,
        products,
        draftTotals: dailyDraftSales.map((s) => s.sale.totalAmount),
      })
  const retailAmount = retail.status === 'ready' ? retail.amount : null

  // The figures the report is made of, once every one of them has been READ (a figure that could not
  // be read is never zero, and a report is never made from one). `totalBalance` is what should be in
  // the till: the money received, less the refunds paid back out of it, less what was spent, plus the
  // retail takings.
  const figures =
    dailyPayments && dailyExpenseTotal !== null && retailAmount !== null
      ? {
          totalPayments: dailyPayments.totalPayments,
          refundsTotal: dailyPayments.refundsTotal,
          totalExpenses: dailyExpenseTotal,
          retail: retailAmount,
          totalBalance:
            dailyPayments.totalPayments -
            dailyPayments.refundsTotal -
            dailyExpenseTotal +
            retailAmount,
        }
      : null
  const isOverspent = figures !== null && figures.totalBalance < 0

  // Pull the day's figures again (after the server said they moved, or a load failed). The product prices
  // too: a price edited since this page loaded is what the server counts the retail at.
  const reloadFigures = () => {
    void dailyPaymentsQuery.refetch()
    void dailyExpenseTotalQuery.refetch()
    if (canReadLabs) void labReadyCasesQuery.refetch()
    if (canReadProducts) void productsQuery.refetch()
    // The legacy draft sales too: one someone else submitted since is not in the server's retail.
    void salesQuery.refetch()
  }

  const addBalanceRow = () => {
    setBalances((prev) => [...prev, { id: crypto.randomUUID(), method: '', amount: '' }])
  }

  const removeBalanceRow = (id: string) => {
    setBalances((prev) => prev.filter((row) => row.id !== id))
  }

  const handleSubmit = () => {
    if (!onSubmit) return

    // The button is off until the day's payments, expenses and product prices have been read; this holds the line.
    if (!figures) {
      toast.error(
        retail.status === 'no-longer-sold'
          ? NO_LONGER_SOLD_MESSAGE
          : 'The day’s payments, expenses and product prices have not loaded yet. Press Reload figures.'
      )
      return
    }

    // Missed reports (past dates) require admin permission + a reason note.
    if (isMissedReport) {
      if (!isAdmin) {
        toast.error('Only admins can submit reports for past dates.')
        return
      }
      if (!adminNote.trim()) {
        toast.error('Please record why this report is being submitted late.')
        return
      }
    }

    const restockedItems = restockDrafts.map((d) => ({
      inventoryId: d.inventoryId,
      inventoryType: d.inventoryType,
      name: d.name,
      quantityAdded: d.quantityAdded,
      location: d.location,
    }))

    // Products already covered by saleIds are not sent again (`linesForReport`): the backend deducts stock
    // for saleIds and productsSold separately.
    const deduplicatedProducts = linesForReport

    const saleIds = dailyDraftSales.map((s) => s.sale.id)

    // Validate additional note when overspent
    if (isOverspent) {
      if (!additionalNote.trim()) {
        toast.error('Please provide an additional note about who we owe.')
        return
      }

      // Submit without balance validation when overspent
      onSubmit({
        reportDate: parseLocalDate(selectedDate),
        checkedInCount: dailyCheckedInPatients.length,
        newPatientsCount: dailyNewPatients.length,
        totalPayments: figures.totalPayments,
        totalExpenses: figures.totalExpenses,
        balances: [], // No balances when overspent
        inventoryUsed: selectedInventory,
        productsSold: deduplicatedProducts,
        restockedItems,
        saleIds,
        additionalNote: additionalNote.trim(),
        isMissedReport,
        adminNote: isMissedReport ? adminNote.trim() : undefined,
      })
      return
    }

    // When not overspent, validate balances
    const cleanedBalances = balances
      .filter((row) => row.method && row.amount)
      .map((row) => ({
        method: row.method,
        // The API speaks CENTS; the input holds cedis.
        amount: Math.round(Number(row.amount) * 100),
      }))

    if (cleanedBalances.length === 0) {
      toast.error('Please add at least one balance entry.')
      return
    }

    if (cleanedBalances.some((row) => Number.isNaN(row.amount))) {
      toast.error('Balance amounts must be valid numbers.')
      return
    }

    if (cleanedBalances.some((row) => row.amount < 0)) {
      toast.error('Balance amounts cannot be negative.')
      return
    }

    // What was counted per method has to add up to what should be in the till: the money received,
    // less the refunds paid out of it, less the expenses (whole pesewas on both sides).
    const balancesSum = cleanedBalances.reduce((sum, b) => sum + b.amount, 0)
    const expectedBalance = figures.totalBalance

    if (balancesSum !== expectedBalance) {
      toast.error(
        `Balance amounts must add up to ${formatCurrency(expectedBalance)}. Current sum: ${formatCurrency(balancesSum)}`
      )
      return
    }

    onSubmit({
      reportDate: parseLocalDate(selectedDate),
      checkedInCount: dailyCheckedInPatients.length,
      newPatientsCount: dailyNewPatients.length,
      totalPayments: figures.totalPayments,
      totalExpenses: figures.totalExpenses,
      balances: cleanedBalances,
      inventoryUsed: selectedInventory,
      productsSold: deduplicatedProducts,
      restockedItems,
      saleIds,
      additionalNote: additionalNote.trim() || undefined,
      isMissedReport,
      adminNote: isMissedReport ? adminNote.trim() : undefined,
    })
  }

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold tracking-tight">Date - Report</h1>
        <div className="flex items-center gap-3">
          <Label htmlFor="report-date" className="text-sm text-muted-foreground">
            Date
          </Label>
          <Input
            id="report-date"
            type="date"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="max-w-[220px]"
          />
          <Button type="button" variant="outline" size="sm" onClick={reloadFigures}>
            Reload figures
          </Button>
        </div>
      </div>

      {isMissedReport && (
        <Card className="border-amber-300 bg-amber-50">
          <CardHeader className="pb-2">
            <CardTitle className="text-base text-amber-900">⚠ Missed Report</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-amber-800">
              This report is being submitted for a past date.{' '}
              {isAdmin
                ? 'Please record the reason it was missed.'
                : 'Only an admin can submit missed reports — please ask your administrator.'}
            </p>
            {isAdmin && (
              <div className="space-y-2">
                <Label htmlFor="adminNote" className="text-amber-900">
                  Reason for late submission <span className="text-red-600">*</span>
                </Label>
                <Textarea
                  id="adminNote"
                  rows={3}
                  placeholder="e.g. Internet outage, receptionist emergency, system failure…"
                  value={adminNote}
                  onChange={(e) => setAdminNote(e.target.value)}
                  className="border-amber-300 focus:border-amber-500 bg-background"
                />
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Total checked-in patients</CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold">
            {dailyCheckedInPatients.length}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Total new patients</CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold">{dailyNewPatients.length}</CardContent>
        </Card>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold">Total payment received</h2>
          <span
            className="text-sm font-semibold text-green-600"
            data-testid="total-payments-received"
          >
            {dailyPayments ? formatCurrency(dailyPayments.totalPayments) : '—'}
          </span>
        </div>
        {/* Paid back to patients out of the till (a deposit refund): not "received", but it lowers
            what should be in the till, so it has its own line. */}
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium text-muted-foreground">Refunds paid out</h3>
          <span className="text-sm font-semibold text-red-600">
            {dailyPayments ? formatCurrency(dailyPayments.refundsTotal) : '—'}
          </span>
        </div>
        {/* What the store sold: cash in the drawer with no payment behind it, so it is part of what should
            be in the till (a figure that could not be worked out is a dash, never zero). */}
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium text-muted-foreground">Retail sales (cash)</h3>
          <span className="text-sm font-semibold text-green-600">
            {figures ? formatCurrency(figures.retail) : '—'}
          </span>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {dailyPayments === null ? (
            <Card>
              <CardContent className="text-sm text-muted-foreground py-6">
                {dailyPaymentsQuery.isError
                  ? 'The payments for this date could not be loaded. Press Reload figures to try again.'
                  : 'Loading the payments for this date…'}
              </CardContent>
            </Card>
          ) : dailyPayments.paymentsHidden ? (
            <Card>
              <CardContent className="text-sm text-muted-foreground py-6">
                {/* The total is authoritative even when the list is withheld, so don't claim there
                    were no payments. */}
                The list of payments is not shown to your role. The total above is included in this
                report.
              </CardContent>
            </Card>
          ) : dailyPayments.payments.length === 0 ? (
            <Card>
              <CardContent className="text-sm text-muted-foreground py-6">
                No payments recorded for this date.
              </CardContent>
            </Card>
          ) : (
            dailyPayments.payments.map((payment) => (
              <Card key={payment.id}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-semibold">
                    {payment.patientName || 'Walk-in'}
                  </CardTitle>
                </CardHeader>
                <CardContent className="text-sm text-muted-foreground">
                  <div className="flex items-center justify-between">
                    <span>{payment.methodLabel}</span>
                    <span className="font-semibold text-foreground">
                      {formatCurrency(payment.amount)}
                    </span>
                  </div>
                  <div className="mt-1 text-xs">
                    {new Date(payment.at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold">Total expenses made</h2>
          <span className="text-sm font-semibold text-red-600">
            {dailyExpenseTotal === null ? '—' : formatCurrency(totalExpenses)}
          </span>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {dailyExpenses.map((expense) => (
            <Card key={expense.id}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold">
                  {categoryLabel(expense.category)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                <div className="flex items-center justify-between">
                  <span>
                    {expense.paymentMethod ? methodLabel(expense.paymentMethod) : 'Expense'}
                  </span>
                  <span className="font-semibold text-foreground">
                    {formatCurrency(expense.amount)}
                  </span>
                </div>
                {expense.description && <div className="mt-1 text-xs">{expense.description}</div>}
              </CardContent>
            </Card>
          ))}
          {dailyExpenses.length === 0 && (
            <Card>
              <CardContent className="text-sm text-muted-foreground py-6">
                {/* The total is authoritative even when the itemised list is
 withheld, so don't claim there were no expenses. A total that could not be read is not "none". */}
                {dailyExpenseTotal === null
                  ? dailyExpenseTotalQuery.isError
                    ? 'The expenses for this date could not be loaded. Press Reload figures to try again.'
                    : 'Loading the expenses for this date…'
                  : totalExpenses > 0
                    ? 'Itemised expenses are not visible to your role. The total above is included in this report.'
                    : 'No expenses recorded for this date.'}
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <h2 className="text-xl font-semibold">Inventory Used</h2>
        <div className="space-y-2">
          <Label>Select inventory items used</Label>
          <InventoryMultiSelect
            value={selectedInventory}
            onChange={setSelectedInventory}
            placeholder="Select inventory items..."
          />
        </div>
      </div>

      <div className="space-y-3">
        <h2 className="text-xl font-semibold">Products Sold</h2>
        <div className="space-y-2">
          <Label>Select products sold</Label>
          <ProductsMultiSelect
            value={selectedProducts}
            onChange={setSelectedProducts}
            placeholder="Select products..."
          />
          {/* The retail takings need the product prices: why they are not shown when they are not. */}
          {retail.status === 'prices-unread' && (
            <p className="text-xs text-muted-foreground">
              {!canReadProducts
                ? 'The product prices are not available to your role.'
                : productsQuery.isError
                  ? 'The product prices could not be loaded. Press Reload figures to try again.'
                  : 'Loading the product prices…'}
            </p>
          )}
          {retail.status === 'no-longer-sold' && (
            <p role="alert" className="text-sm text-destructive-text">
              {NO_LONGER_SOLD_MESSAGE}
            </p>
          )}
          {dailyDraftSales.length > 0 && (
            <div className="mt-4 p-4 border rounded-md bg-muted/50">
              <h3 className="text-sm font-medium mb-2">Draft Sales Queue (Auto-included)</h3>
              <ul className="text-sm space-y-1">
                {dailyDraftSales.map((s) => (
                  <li key={s.sale.id} className="flex justify-between">
                    <span>
                      {s.product?.name || 'Unknown Product'} (x{s.sale.quantity})
                    </span>
                    <span className="text-muted-foreground">
                      {formatCurrency(s.sale.totalAmount)}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground mt-3">
                These draft items will be submitted automatically when creating this report.
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <PackagePlus className="h-5 w-5" />
            Restocking
          </h2>
          <span className="text-xs text-muted-foreground">
            {restockDrafts.length} item{restockDrafts.length === 1 ? '' : 's'} pending
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          Items recorded as restocked during the day. Stock is applied when the report is submitted.
          Add new entries from the dashboard Low Stock card.
        </p>
        {restockDrafts.length === 0 ? (
          <Card>
            <CardContent className="text-sm text-muted-foreground py-6">
              No restocks recorded for this date.
            </CardContent>
          </Card>
        ) : (
          <div className="rounded-md border divide-y">
            {restockDrafts.map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium truncate">{d.name}</p>
                  <p className="text-xs text-muted-foreground">
                    +{d.quantityAdded}
                    {d.inventoryType === 'product' ? ' · Product' : ' · Inventory'}
                    {d.location ? ` · ${d.location}` : ''}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-destructive"
                  onClick={() => handleRemoveRestock(d.id)}
                  aria-label={`Remove ${d.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Lab bills to pay — a list, never a gate: a lab case's cost is booked when it is ordered, so the
          report does not wait for the lab to be paid. */}
      {canReadLabs && (
        <div className="space-y-3" data-testid="lab-bills-section">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold flex items-center gap-2">
              <FlaskConical className="h-5 w-5" />
              Lab bills to pay
            </h2>
            <span className="text-xs text-muted-foreground">
              {labBillsUnread || labBillsLoading
                ? '—'
                : `${labReadyCases.length} bill${labReadyCases.length === 1 ? '' : 's'} to pay`}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            The cost of these lab cases is already on the books. When you pay the lab, check the
            amount, choose how you paid and press Record. You can submit the report with bills still
            unpaid.
          </p>
          {labBillsUnread || labBillsLoading ? (
            <Card>
              <CardContent className="text-sm text-muted-foreground py-6">
                {labBillsUnread
                  ? 'The lab bills could not be loaded. Press Reload figures to try again.'
                  : 'Loading the lab bills…'}
              </CardContent>
            </Card>
          ) : labReadyCases.length === 0 ? (
            <Card>
              <CardContent className="text-sm text-muted-foreground py-6">
                No lab bills waiting to be paid.
              </CardContent>
            </Card>
          ) : (
            <div className="rounded-md border divide-y">
              {labReadyCases.map((c) => (
                <LabExpenseRow
                  key={c.id}
                  labCase={c}
                  clearing={
                    clearLabExpenseMutation.isPending &&
                    clearLabExpenseMutation.variables?.caseId === c.id
                  }
                  onClear={(amount, paymentMethod) =>
                    handleClearLabExpense(c.id, amount, paymentMethod)
                  }
                />
              ))}
            </div>
          )}
        </div>
      )}

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold">
            {isOverspent ? 'Outstanding Amount (Deficit)' : 'Balance'}
          </h2>
          <span className={`text-lg font-bold ${isOverspent ? 'text-red-600' : 'text-green-600'}`}>
            {figures ? formatCurrency(Math.abs(figures.totalBalance)) : '—'}
            {isOverspent && ' (DEFICIT)'}
          </span>
        </div>

        {figures && isOverspent ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4">
            <p className="text-sm font-medium text-red-800 mb-2">
              ⚠️ {figures.refundsTotal > 0 ? 'Expenses and refunds' : 'Expenses'} exceed payments
              {figures.retail > 0 ? ' and retail sales' : ''} by{' '}
              {formatCurrency(Math.abs(figures.totalBalance))}
            </p>
            <p className="text-xs text-red-600 mb-3">
              Since expenses are higher than payments, please provide details about the outstanding
              amount.
            </p>
            <div className="space-y-2">
              <Label htmlFor="additionalNote" className="text-red-800">
                Additional Note <span className="text-red-600">*</span>
              </Label>
              <Input
                id="additionalNote"
                placeholder="Who do we owe?"
                value={additionalNote}
                onChange={(e) => setAdditionalNote(e.target.value)}
                className="border-red-300 focus:border-red-500"
                required={isOverspent}
              />
            </div>
          </div>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {figures
                ? `Note: Individual balances must add up to ${formatCurrency(figures.totalBalance)} (payments received and retail sales, less refunds paid out and expenses)`
                : 'Note: The balances can be counted once the day’s payments, expenses and product prices have loaded.'}
            </p>
            <div className="space-y-3">
              {balances.map((row) => (
                <div key={row.id} className="grid gap-3 md:grid-cols-[1fr_1fr_auto] items-end">
                  <div className="space-y-2">
                    <Label>Payment Method</Label>
                    {/* The till holds money RECEIVED. The day's total these balances must add up to
                        counts a payment whose method is Insurance (once the clinic has Insurance
                        switched on, so the row follows that switch like any picker where money
                        arrives) and never one paid from Wallet credit, so Wallet is left out. */}
                    <PaymentMethodSelect
                      excludeMethods={['wallet']}
                      value={row.method}
                      onValueChange={(value) =>
                        setBalances((prev) =>
                          prev.map((entry) =>
                            entry.id === row.id ? { ...entry, method: value } : entry
                          )
                        )
                      }
                      placeholder="Select method"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Balance left (GHS)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      value={row.amount}
                      onChange={(e) =>
                        setBalances((prev) =>
                          prev.map((entry) =>
                            entry.id === row.id ? { ...entry, amount: e.target.value } : entry
                          )
                        )
                      }
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    {balances.length > 1 && (
                      <Button variant="outline" onClick={() => removeBalanceRow(row.id)}>
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
              ))}
              <Button variant="outline" onClick={addBalanceRow}>
                Add Payment Method
              </Button>
            </div>
          </>
        )}
      </div>

      <div className="text-sm text-muted-foreground">
        Submitted by: <span className="font-medium text-foreground">{submittedBy}</span>
      </div>

      {onSubmit && (
        <div className="flex items-center justify-end gap-3">
          {!figures && (
            <p className="text-xs text-muted-foreground">
              {retail.status === 'no-longer-sold'
                ? 'Submit is available once the product that is no longer sold is removed.'
                : 'Submit is available once the day’s payments, expenses and product prices have loaded.'}
            </p>
          )}
          <Button onClick={handleSubmit} disabled={isSubmitting || !figures}>
            {isSubmitting ? 'Submitting...' : 'Submit Report'}
          </Button>
        </div>
      )}
    </div>
  )
}

// ── Lab bill row ─────────────────────────────────────────────────────────────
// Inline payment-method picker + amount field per lab bill still to pay. The
// amount defaults to the case's labCost; receptionist confirms (or adjusts)
// and clicks Record to fire clearLabExpense().

function LabExpenseRow({
  labCase,
  clearing,
  onClear,
}: {
  labCase: LabExpenseReadyCase
  clearing: boolean
  onClear: (amount: number, paymentMethod: string) => void
}) {
  // labCase.labCost/cost are integer CENTS (like every other money column);
  // centsToInput renders them as the cedis string this field edits.
  const defaultAmount = centsToInput(labCase.labCost ?? labCase.cost ?? 0)
  const [amount, setAmount] = useState(defaultAmount)
  const [method, setMethod] = useState<string>('')

  const patientName = labCase.patient?.name ?? labCase.externalPatientName ?? 'Patient'
  const vendorName = labCase.vendor?.name ?? 'Lab'

  function submit() {
    const amt = inputToCents(amount)
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error('Enter a valid amount.')
      return
    }
    if (!method) {
      toast.error('Pick a payment method.')
      return
    }
    onClear(amt, method)
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-[1fr_120px_140px_auto] gap-2 px-3 py-2 items-center">
      <div className="min-w-0">
        <p className="text-sm font-medium truncate">
          {labCase.caseNumber} · {labCase.serviceName}
        </p>
        <p className="text-xs text-muted-foreground truncate">
          To {vendorName} · for {patientName}
        </p>
      </div>
      <Input
        type="number"
        step="0.01"
        min={0}
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        className="h-8 text-sm"
      />
      <PaymentMethodSelect
        value={method}
        onValueChange={setMethod}
        // A lab is paid out of the till or the bank: the server refuses Wallet credit and Insurance
        // after Record, so they are not offered.
        purpose="cash_methods"
        className="h-8 text-sm"
        placeholder="Method"
      />
      <Button type="button" size="sm" onClick={submit} disabled={clearing} className="shrink-0">
        {clearing ? 'Recording…' : 'Record'}
      </Button>
    </div>
  )
}
