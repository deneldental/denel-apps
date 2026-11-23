import { Banknote, Calendar, CircleSlash, FileText, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Card } from '@/shared/components/ui/card'
import { useInsuranceEnabled } from '@/shared/hooks/use-insurance-enabled'
import { formatCurrency } from '@/shared/utils/currency'

export type AcceptPaymentType = 'one-time' | 'plan' | 'insurance' | 'no-payment' | 'invoice'

/** An invoice that already exists for the visit being paid (a walk-in's own), and what is owed on it. */
export interface PayableInvoice {
  id: string
  invoiceNumber: string
  /** Pesewas still owed. */
  balance: number
}

interface AcceptPaymentCardGridProps {
  /** Called with the selected payment type. */
  onSelect: (type: AcceptPaymentType) => void
  /** Show the "No payment" card. Defaults to false — that card only makes
   *  sense from the appointment check-in flow, where it represents the
   *  receptionist checking the patient in without taking any money (with a
   *  short reason captured for the record). */
  includeNoPayment?: boolean
  /**
   * The visit already has this invoice. "Pay invoice INV-… (GH₵X due)" then REPLACES the One-time
   * card: a one-time payment would raise a second invoice for the same services and leave this one
   * open.
   */
  invoice?: PayableInvoice
}

interface CardDef {
  type: AcceptPaymentType
  title: string
  description: string
  Icon: typeof Banknote
}

/**
 * The column count for the number of cards (a literal class each, so Tailwind finds them): the cards
 * sit in one row from md up, and a count that leaves an empty column looks unfinished.
 */
const COLUMNS: Record<number, string> = {
  2: 'md:grid-cols-2',
  3: 'md:grid-cols-3',
  4: 'md:grid-cols-4',
}

/**
 * Card grid for the Accept Payment dialog (M5.3 — Phase B).
 *
 * Every option sits in ONE row on md+ screens — one column per card: two, three
 * or four, depending on whether the Insurance card and the "No payment" card
 * are included — and collapses to a single column below md, where a row of
 * cards would be too narrow to read.
 *
 * The Insurance card is offered only while Insurance is switched on at the
 * clinic (Settings → Module Visibility; off until the clinic uses it) and
 * fails closed until that has been read. `AcceptPaymentSheet` still handles
 * the choice, so switching Insurance on again brings the whole flow back.
 *
 * The host panel must be wide enough for the row: Tailwind's `md:` breakpoint
 * is viewport-based, not container-based, so a desktop viewport fires it
 * regardless of how narrow the sheet is. `AcceptPaymentSheet` widens itself to
 * match; any new caller in a narrow container needs to do the same.
 */
export function AcceptPaymentCardGrid({
  onSelect,
  includeNoPayment = false,
  invoice,
}: AcceptPaymentCardGridProps) {
  const insuranceOn = useInsuranceEnabled()
  const cards: CardDef[] = [
    invoice
      ? {
          type: 'invoice',
          title: `Pay invoice ${invoice.invoiceNumber}`,
          description: `${formatCurrency(invoice.balance)} due`,
          Icon: FileText,
        }
      : {
          type: 'one-time',
          title: 'One-time payment',
          description: 'Record a one-off payment for treatments',
          Icon: Banknote,
        },
    {
      type: 'plan',
      title: 'Payment plan',
      description: "Record an installment on a patient's plan",
      Icon: Calendar,
    },
    ...(insuranceOn
      ? ([
          {
            type: 'insurance',
            title: 'Insurance',
            description: 'Covered by an insurance company',
            Icon: ShieldCheck,
          },
        ] as CardDef[])
      : []),
    ...(includeNoPayment
      ? ([
          {
            type: 'no-payment',
            title: 'No payment',
            description: 'Check in without taking any money — capture a reason',
            Icon: CircleSlash,
          },
        ] as CardDef[])
      : []),
  ]

  return (
    <div className={cn('grid grid-cols-1 gap-3', COLUMNS[cards.length])}>
      {cards.map(({ type, title, description, Icon }) => (
        <Card
          key={type}
          role="button"
          tabIndex={0}
          onClick={() => onSelect(type)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onSelect(type)
            }
          }}
          className={cn(
            'group flex h-full cursor-pointer flex-col items-start gap-2 p-4',
            'outline-none transition-colors',
            'hover:border-primary hover:bg-accent',
            'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
          )}
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted group-hover:bg-primary/10">
            <Icon className="h-5 w-5 text-foreground" />
          </div>
          <div className="font-medium leading-tight">{title}</div>
          <div className="text-sm leading-snug text-muted-foreground">{description}</div>
        </Card>
      ))}
    </div>
  )
}
