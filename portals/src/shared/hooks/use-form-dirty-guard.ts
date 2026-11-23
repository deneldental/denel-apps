import { useCallback, useEffect, useRef, useState } from 'react'

interface UseFormDirtyGuardOptions {
  /**
   * Is the sheet or dialog this form lives in on screen? A closed one has nothing to lose, so it
   * never makes the browser ask "Leave site?". Required, as in the HR copy: there is no default, so
   * a form can never be armed by a caller that did not say it is open (it used to default to `true`,
   * which armed every changed form for the life of the page, saved or discarded or not). Pass the
   * sheet's or dialog's own `open`; `true` only for a form that is mounted only while it is shown.
   */
  open: boolean
  /** Whether the form currently has unsaved changes. */
  isDirty: boolean
  /**
   * Downstream `onOpenChange` handler (from `<Sheet>` / `<SheetFormLayout>` / `<Dialog>`).
   * When the user confirms discard, this is called with `false` to actually close.
   */
  onClose: () => void
  /**
   * Also warn via the browser's built-in `beforeunload` prompt when the tab is
   * closed or reloaded with a dirty form. Defaults to `true`.
   */
  warnOnBrowserUnload?: boolean
}

interface UseFormDirtyGuardReturn {
  /**
   * Guarded `onOpenChange` handler — pass this to `<Sheet>` or `<SheetFormLayout>`.
   * Intercepts close attempts when the form is dirty and raises the confirm dialog.
   */
  guardedOnOpenChange: (open: boolean) => void
  /** True while the `ConfirmDiscardDialog` should be shown. */
  confirmOpen: boolean
  /** Called when the user confirms they want to discard unsaved changes. */
  confirmDiscard: () => void
  /** Called when the user cancels the discard prompt (i.e. stays on the form). */
  cancelDiscard: () => void
}

/**
 * Is there work on screen that leaving the page would lose? Only a form that is open AND changed.
 * A closed sheet keeps its fields (often compared with an empty state, so "different from the
 * saved record") but nobody sees them: they must not make the browser ask "leave this page?".
 */
export function hasUnsavedWork(state: { open: boolean; isDirty: boolean }): boolean {
  return state.open && state.isDirty
}

/**
 * Ask the browser to warn before leaving the page, for as long as there is unsaved work. Returns
 * the function that stops asking, or nothing when there is nothing to warn about (so a page that
 * mounts several closed sheets does not arm one listener per sheet).
 */
export function armUnloadWarning(
  state: { open: boolean; isDirty: boolean },
  target: Pick<Window, 'addEventListener' | 'removeEventListener'>
): (() => void) | undefined {
  if (!hasUnsavedWork(state)) return undefined
  const handler = (event: BeforeUnloadEvent) => {
    // Spec-compliant: setting returnValue triggers the native confirm.
    event.preventDefault()
    event.returnValue = ''
  }
  target.addEventListener('beforeunload', handler)
  return () => target.removeEventListener('beforeunload', handler)
}

/**
 * Prevents accidental loss of unsaved form data.
 *
 * Wire this into any surface (Sheet, Dialog) that hosts a form. When the user
 * tries to close a dirty form via outside-click, ESC, or a Cancel button, the
 * guarded handler raises a confirm dialog instead of immediately closing.
 *
 * Also attaches a `beforeunload` listener so closing the tab / reloading shows
 * the browser's native prompt while the form is open and changed. `open` is required: a sheet or
 * dialog that stays mounted while closed (most do) keeps its fields, and the guard cannot tell a
 * closed form from an open one without it. A form that has been saved or discarded must also hold
 * nothing that counts as changed while it stays open (a receipt on screen, a parent that has not
 * closed it yet): clear its fields, or leave them out of `isDirty`.
 *
 * ```tsx
 * const [open, setOpen] = useState(false)
 * const { guardedOnOpenChange, confirmOpen, confirmDiscard, cancelDiscard } =
 *   useFormDirtyGuard({
 *     open,
 *     isDirty: hasUnsavedChanges,
 *     onClose: () => setOpen(false),
 *   })
 *
 * <SheetFormLayout open={open} onOpenChange={guardedOnOpenChange} ... />
 * <ConfirmDiscardDialog
 *   open={confirmOpen}
 *   onConfirm={confirmDiscard}
 *   onCancel={cancelDiscard}
 * />
 * ```
 */
export function useFormDirtyGuard({
  open,
  isDirty,
  onClose,
  warnOnBrowserUnload = true,
}: UseFormDirtyGuardOptions): UseFormDirtyGuardReturn {
  const [confirmOpen, setConfirmOpen] = useState(false)

  // Keep a live ref so the close handler always sees the current isDirty.
  const isDirtyRef = useRef(isDirty)
  useEffect(() => {
    isDirtyRef.current = isDirty
  }, [isDirty])

  useEffect(() => {
    if (!warnOnBrowserUnload) return
    return armUnloadWarning({ open, isDirty }, window)
  }, [warnOnBrowserUnload, open, isDirty])

  const guardedOnOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) return // Opening is never guarded.
      if (isDirtyRef.current) {
        setConfirmOpen(true)
        return
      }
      onClose()
    },
    [onClose]
  )

  const confirmDiscard = useCallback(() => {
    setConfirmOpen(false)
    onClose()
  }, [onClose])

  const cancelDiscard = useCallback(() => {
    setConfirmOpen(false)
  }, [])

  return {
    guardedOnOpenChange,
    confirmOpen,
    confirmDiscard,
    cancelDiscard,
  }
}
