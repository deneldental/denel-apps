import { DialogContent as DialogContentBase } from '@denel/ui/dialog'
import * as React from 'react'
import { ignoreToastInteraction } from '@/shared/lib/ignore-toast-interaction'

export * from '@denel/ui/dialog'

/**
 * The shared dialog content, which ignores an interaction that starts inside a toast: pressing a toast's
 * button (the bell's "Reviewed") is an outside press for Radix and closed the dialog being typed in
 * (P2-201). Done here once so every dialog in the portal is covered; this local export takes the place of
 * the package's `DialogContent` in the re-export above. A caller's own `onInteractOutside` and
 * `onPointerDownOutside` are still called, and still decide when they prevent the close.
 */
export const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogContentBase>,
  React.ComponentPropsWithoutRef<typeof DialogContentBase>
>(({ onInteractOutside, onPointerDownOutside, ...props }, ref) => (
  <DialogContentBase
    ref={ref}
    {...props}
    onInteractOutside={(event) => {
      ignoreToastInteraction(event)
      onInteractOutside?.(event)
    }}
    onPointerDownOutside={(event) => {
      ignoreToastInteraction(event)
      onPointerDownOutside?.(event)
    }}
  />
))
DialogContent.displayName = DialogContentBase.displayName
