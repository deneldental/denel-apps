import { Banknote, Pencil } from 'lucide-react'
import { Field } from '@/features/specialists/components/field'
import type { Specialist } from '@/lib/actions/specialists'
import { Button } from '@/shared/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/components/ui/card'

/**
 * The commission terms at the top of a specialist's Commission tab.
 *
 * Every specialist, internal or external, earns commission on the services they perform: at the rate
 * a service sets for them, else at their default rate. What the card shows depends on that default
 * rate alone, never on the type.
 */
export function CommissionStep({
  specialist,
  canEdit,
  onEdit,
}: {
  specialist: Specialist
  canEdit: boolean
  onEdit: () => void
}) {
  const receivesCommission = specialist.defaultCommissionRate > 0
  // "Use Edit" only where the Edit button is there to use.
  const noDefaultRate = `No default commission rate is set. This specialist earns commission only on services that set a rate for them.${canEdit ? ' Use Edit to set a default.' : ''}`

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 pb-3">
        <div>
          <CardTitle className="text-base flex items-center gap-2">
            <Banknote className="h-4 w-4" />
            Commission
          </CardTitle>
          <CardDescription>
            The rate this specialist earns on the services they perform, and how they are paid.
          </CardDescription>
        </div>
        {canEdit && (
          <Button variant="outline" size="sm" onClick={onEdit}>
            <Pencil className="mr-2 h-3.5 w-3.5" />
            Edit
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {!receivesCommission && (
          <p className="text-sm italic text-muted-foreground">{noDefaultRate}</p>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {receivesCommission && (
            <Field label="Default commission rate" value={`${specialist.defaultCommissionRate}%`} />
          )}
          <Field
            label="Payout method"
            value={specialist.payoutMethod?.replace(/_/g, ' ') ?? null}
            capitalize
          />
        </div>
      </CardContent>
    </Card>
  )
}
