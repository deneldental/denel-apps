import { SheetContent as SheetContentBase } from '@denel/ui/sheet'
import * as React from 'react'
import { ignoreToastInteraction } from '@/shared/lib/ignore-toast-interaction'

export * from '@denel/ui/sheet'

/**
 * The shared sheet content, which ignores an interaction that starts inside a toast: pressing a toast's
 * button (the bell's "Reviewed") is an outside press for Radix and closed the sheet being typed in
 * (P2-201). Done here once so every sheet in the portal is covered; this local export takes the place of
 * the package's `SheetContent` in the re-export above. A caller's own `onInteractOutside` and
 * `onPointerDownOutside` are still called, and still decide when they prevent the close.
 */
export const SheetContent = React.forwardRef<
  React.ElementRef<typeof SheetContentBase>,
  React.ComponentPropsWithoutRef<typeof SheetContentBase>
>(({ onInteractOutside, onPointerDownOutside, ...props }, ref) => (
  <SheetContentBase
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
SheetContent.displayName = SheetContentBase.displayName
