import { cn } from '@/lib/utils'

/**
 * The note a doctor typed on an estimate (`invoices.internal_note`, Task 8.6 / P2-22), drawn for the staff
 * who work with the estimate: the doctor who made it and reception who confirms it. It is the clinic's:
 * it is never on the invoice's description, a statement or anything the patient is sent. Nothing is drawn
 * when there is no note.
 */
export function DoctorNote({
  note,
  className,
}: {
  note: string | null | undefined
  className?: string
}) {
  const text = note?.trim()
  if (!text) return null
  return (
    <div className={cn('rounded-lg border bg-muted/30 p-3', className)}>
      <p className="text-xs font-medium text-muted-foreground">Note from the doctor</p>
      <p className="mt-1 whitespace-pre-wrap text-sm">{text}</p>
    </div>
  )
}
