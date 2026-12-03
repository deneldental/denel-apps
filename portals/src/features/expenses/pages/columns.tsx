import { useQueryClient } from '@tanstack/react-query'
import type { ColumnDef } from '@tanstack/react-table'
import { format } from 'date-fns'
import { Eye, Lock, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { EditExpenseSheet } from '@/features/expenses/components/edit-expense-sheet'
import { deleteExpense } from '@/lib/actions/expenses'
import type { expenses } from '@/lib/db/schema'
import { useCan } from '@/lib/permissions-context'
import { queryKeys } from '@/lib/query-keys'
import { DataTableColumnHeader } from '@/shared/components/data-table/data-table-column-header'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import { DeleteConfirmationDialog } from '@/shared/components/ui/delete-confirmation-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/shared/components/ui/dropdown-menu'
import { useExpenseCategoryLabel, usePaymentMethodLabel } from '@/shared/hooks/use-lookup-label'
import { formatCurrency } from '@/shared/utils/currency'

export type Expense = typeof expenses.$inferSelect

function ExpenseActions({
  expense,
  onViewDetails,
}: {
  expense: Expense
  /** Opens the list's details sheet for this expense: what a click on the row does (P2-217). */
  onViewDetails?: () => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const categoryLabel = useExpenseCategoryLabel()
  const [showEditDialog, setShowEditDialog] = useState(false)
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  // `DELETE /api/expenses/:id` needs expenses:delete, which the front desk does not hold: without it
  // the item is not offered (it used to be, and only ever answered "Unauthorized").
  const canDelete = useCan('expenses', 'delete')

  const handleDelete = async () => {
    const result = await deleteExpense(expense.id)

    if (result.success) {
      toast.success('Expense deleted successfully')
      queryClient.invalidateQueries({ queryKey: queryKeys.expenses.all })
    } else {
      toast.error(result.error || 'Failed to delete expense')
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="h-8 w-8 p-0">
            <span className="sr-only">Open menu</span>
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {/* The details live in a slide-in sheet of the list: `/expenses/view/:id` only redirects back to
              it, so the item used to do nothing. A table with no sheet to open still goes there. */}
          <DropdownMenuItem
            onClick={() =>
              onViewDetails ? onViewDetails() : navigate(`/expenses/view/${expense.id}`)
            }
          >
            <Eye className="mr-2 h-4 w-4" />
            View Details
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setShowEditDialog(true)}>
            <Pencil className="mr-2 h-4 w-4" />
            Edit
          </DropdownMenuItem>
          {canDelete && (
            <DropdownMenuItem
              onClick={() => setShowDeleteDialog(true)}
              className="text-destructive"
            >
              <Trash2 className="mr-2 h-4 w-4" />
              Delete
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {showEditDialog && (
        <EditExpenseSheet
          expense={expense}
          open={showEditDialog}
          onOpenChange={setShowEditDialog}
        />
      )}

      {showDeleteDialog && (
        <DeleteConfirmationDialog
          open={showDeleteDialog}
          onOpenChange={setShowDeleteDialog}
          onConfirm={handleDelete}
          title="Delete Expense"
          description="Are you sure you want to delete this expense? This action cannot be undone."
          itemName={`${categoryLabel(expense.category)} - ${formatCurrency(expense.amount)}`}
        />
      )}
    </>
  )
}

/** The category as the clinic names it (the Expense Categories lookup), with the daily-report lock beside it. */
function ExpenseCategoryCell({ expense }: { expense: Expense }) {
  const categoryLabel = useExpenseCategoryLabel()
  // M5.6 — show a muted lock icon for expenses attached to a daily report.
  // Visible to all roles; title-attribute doubles as accessible label.
  const isLocked = Boolean(expense.dailyReportId)
  return (
    <div className="flex items-center gap-1.5">
      <Badge variant="outline">{categoryLabel(expense.category)}</Badge>
      {isLocked && (
        <span
          role="img"
          aria-label="Locked — attached to a daily report"
          title="Locked — attached to a daily report"
          className="inline-flex"
        >
          <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        </span>
      )}
    </div>
  )
}

/** The payment method as the clinic names it (the Payment Methods lookup the pickers read). */
function ExpenseMethodCell({ method }: { method: string | null }) {
  const methodLabel = usePaymentMethodLabel()
  return <div>{method ? methodLabel(method) : '-'}</div>
}

export const columns: ColumnDef<Expense>[] = [
  {
    accessorKey: 'date',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Date" />,
    cell: ({ row }) => {
      const date = row.getValue('date') as Date
      return <div>{format(new Date(date), 'MMM d, yyyy')}</div>
    },
  },
  {
    accessorKey: 'category',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Category" />,
    cell: ({ row }) => <ExpenseCategoryCell expense={row.original} />,
    filterFn: (row, id, value) => {
      return value.includes(row.getValue(id))
    },
  },
  {
    accessorKey: 'amount',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Amount" />,
    cell: ({ row }) => {
      const amount = row.getValue('amount') as number
      return <div className="font-medium">{formatCurrency(amount)}</div>
    },
  },
  {
    accessorKey: 'description',
    id: 'description',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Description" />,
    cell: ({ row }) => {
      const description = row.getValue('description') as string
      return <div className="max-w-[300px] truncate">{description || '-'}</div>
    },
  },
  {
    accessorKey: 'paidTo',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Paid To" />,
    cell: ({ row }) => {
      const paidTo = row.getValue('paidTo') as string
      return <div>{paidTo || '-'}</div>
    },
  },
  {
    accessorKey: 'paymentMethod',
    header: ({ column }) => <DataTableColumnHeader column={column} title="Payment Method" />,
    cell: ({ row }) => <ExpenseMethodCell method={row.original.paymentMethod} />,
  },
  {
    accessorKey: 'attachmentUrl',
    header: 'Attachment',
    cell: ({ row }) => {
      const url = row.getValue('attachmentUrl') as string | null
      if (!url) return <div className="text-muted-foreground">-</div>
      return (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 hover:underline text-sm"
        >
          Download
        </a>
      )
    },
  },
  {
    id: 'actions',
    cell: ({ row, table }) => {
      // The list hands the table the handler its row click runs (`meta.onRowClick`, `ExpensesClient`): the menu's
      // View Details runs it for this row. A table with none (the week page) leaves the item to navigate.
      const meta = table?.options.meta as { onRowClick?: (expense: Expense) => void } | undefined
      const onRowClick = meta?.onRowClick
      return (
        <ExpenseActions
          expense={row.original}
          onViewDetails={onRowClick ? () => onRowClick(row.original) : undefined}
        />
      )
    },
  },
]
