import { Toaster } from 'sonner'

/**
 * The portal's toaster. It asks for pointer events itself: while a Radix modal (a sheet, a dialog) is open it
 * sets `pointer-events: none` on the body, the property is inherited, and sonner never gives it back, so the
 * toaster and its buttons (the bell's "Reviewed") were not pressable above a modal: the press fell through to
 * the modal's full-screen overlay, closed the sheet and threw away what was typed in it (P2-201, review I-1).
 * `style` lands on the list the toasts live in (`data-sonner-toaster`), and the toasts inherit it. The Dialog
 * and Sheet content (`ignore-toast-interaction.ts`) then keep a press on a toast from closing the modal.
 */
export function SonnerToaster() {
  return <Toaster position="top-center" richColors style={{ pointerEvents: 'auto' }} />
}
