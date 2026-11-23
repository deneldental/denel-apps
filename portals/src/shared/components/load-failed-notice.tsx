import { AlertCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/shared/components/ui/button'

/**
 * What a list shows when it could not be read. A failed read must never look like an empty list: the
 * administrator would be invited to create what is already there ("Create first template"), or told
 * the clinic has no specialists. Says what failed and offers the one thing to do — try again.
 */
export function LoadFailedNotice({
  message,
  onRetry,
  retrying = false,
  className,
}: {
  /** What could not be loaded, as a sentence ("Could not load the templates."). */
  message: string
  onRetry: () => void
  /** True while the retry is running. */
  retrying?: boolean
  className?: string
}) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm',
        className
      )}
    >
      <p className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
        <span>{message}</span>
      </p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
        {retrying ? 'Trying again…' : 'Try again'}
      </Button>
    </div>
  )
}
