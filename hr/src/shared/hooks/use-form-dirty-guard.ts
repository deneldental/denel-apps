import { useCallback, useEffect, useRef, useState } from 'react'

interface UseFormDirtyGuardOptions {
  /** Is the sheet or dialog this form lives in on screen? A closed one has nothing to lose. */
  open: boolean
  /** Whether the form currently has unsaved changes. */
  isDirty: boolean
  /** Downstream close handler — called with the form actually closing. */
  onClose: () => void
  /** Also warn via the browser's `beforeunload` prompt. Defaults to `true`. */
  warnOnBrowserUnload?: boolean
}

interface UseFormDirtyGuardReturn {
  guardedOnOpenChange: (open: boolean) => void
  confirmOpen: boolean
  confirmDiscard: () => void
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
    event.preventDefault()
    event.returnValue = ''
  }
  target.addEventListener('beforeunload', handler)
  return () => target.removeEventListener('beforeunload', handler)
}

/**
 * Prevents accidental loss of unsaved form data. Wire `guardedOnOpenChange`
 * into a Sheet/Dialog; closing a dirty form raises a confirm dialog instead of
 * closing. Also attaches a `beforeunload` listener while the form is open and changed.
 */
export function useFormDirtyGuard({
  open,
  isDirty,
  onClose,
  warnOnBrowserUnload = true,
}: UseFormDirtyGuardOptions): UseFormDirtyGuardReturn {
  const [confirmOpen, setConfirmOpen] = useState(false)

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
