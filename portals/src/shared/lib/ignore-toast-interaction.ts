/** What sonner draws: the list at the app's root (`data-sonner-toaster`) and one item per toast (`data-sonner-toast`). */
const TOAST_SELECTOR = '[data-sonner-toast], [data-sonner-toaster]'

/** The part of Radix's outside-interaction event this reads: a pointer-down or a focus move, with its origin. */
type OutsideInteraction = {
  target: EventTarget | null
  detail?: { originalEvent?: { target: EventTarget | null } }
  preventDefault: () => void
}

function insideToast(target: EventTarget | null | undefined): boolean {
  return target instanceof Element && target.closest(TOAST_SELECTOR) !== null
}

/**
 * Keep a sheet or dialog open when the interaction that would close it started inside a toast.
 *
 * Radix closes a dialog on any pointer-down or focus move outside its content, and a toast is outside it:
 * it is drawn at the app's root, not inside the dialog. Pressing a toast's button (the bell's "Reviewed")
 * therefore closed the sheet being typed in and threw the typing away (P2-201). Call this first in a
 * content's `onInteractOutside` and `onPointerDownOutside`; it prevents the close only for a toast, so a
 * press anywhere else outside still closes the dialog.
 */
export function ignoreToastInteraction(event: OutsideInteraction): void {
  if (insideToast(event.target) || insideToast(event.detail?.originalEvent?.target)) {
    event.preventDefault()
  }
}
