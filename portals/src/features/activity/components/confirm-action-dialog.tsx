import { Loader2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/components/ui/dialog'

interface ConfirmActionDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  /** The answer that leaves things as they are ("Keep open", "Keep"). */
  keepLabel: string
  /** The answer that does it ("Mark completed", "Cancel estimate"). */
  confirmLabel: string
  /** A red answer, for one that withdraws something. */
  destructive?: boolean
  /** The request is on its way: both answers are off, and the question cannot be closed under it. */
  busy?: boolean
  onConfirm: () => void
  /** What the question needs besides its words (a reason box). */
  children?: ReactNode
}

/**
 * A question with two answers, asked before an action that cannot be taken back on the Activity list:
 * the shape of Appointment Details' "Mark this visit as completed?" and of Cancel Visit's question, so the
 * list's own buttons ask the way the rest of the portal does.
 */
export function ConfirmActionDialog({
  open,
  onOpenChange,
  title,
  description,
  keepLabel,
  confirmLabel,
  destructive = false,
  busy = false,
  onConfirm,
  children,
}: ConfirmActionDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="mt-1">{description}</DialogDescription>
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {keepLabel}
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
