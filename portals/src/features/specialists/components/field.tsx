import { cn } from '@/lib/utils'

/** One read-only label + value pair on a specialist's page; an empty value reads "—". */
export function Field({
  label,
  value,
  capitalize,
}: {
  label: string
  value: string | null | undefined
  capitalize?: boolean
}) {
  return (
    <div>
      <h4 className="text-sm font-medium text-muted-foreground">{label}</h4>
      <p
        className={cn(
          'text-sm',
          capitalize && 'capitalize',
          !value && 'italic text-muted-foreground'
        )}
      >
        {value || '—'}
      </p>
    </div>
  )
}
