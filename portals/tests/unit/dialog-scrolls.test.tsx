/**
 * Dialogs scroll instead of hiding their title and buttons (Fix batch F1, UX-4).
 *
 * `DialogContent` and `AlertDialogContent` are centred with `fixed top-[50%] translate-y-[-50%]` and
 * had no height limit, while the page behind a Radix dialog cannot scroll. A tall dialog — the SMS
 * template editor, a stage with its notices, a delete with a reason box — on a 360 x 640 phone or a
 * laptop at 125 to 150 percent zoom put its title and its Save button outside the screen, out of
 * reach. One change in the shared content repairs every caller.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/shared/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/shared/components/ui/dialog'

const MAX_HEIGHT = 'max-h-[calc(100dvh-2rem)]'

describe('Dialog', () => {
  it('is never taller than the screen, and scrolls inside', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Edit template</DialogTitle>
          <DialogDescription>A tall form</DialogDescription>
        </DialogContent>
      </Dialog>
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveClass(MAX_HEIGHT, 'overflow-y-auto')
  })

  it('keeps the centring and the width it always had', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Edit template</DialogTitle>
          <DialogDescription>A tall form</DialogDescription>
        </DialogContent>
      </Dialog>
    )
    expect(screen.getByRole('dialog')).toHaveClass('fixed', 'top-[50%]', 'max-w-lg', 'p-6')
  })

  it('a caller that sets its own height keeps it', () => {
    render(
      <Dialog open>
        <DialogContent className="max-h-[90vh]">
          <DialogTitle>Registration</DialogTitle>
          <DialogDescription>Its own limit</DialogDescription>
        </DialogContent>
      </Dialog>
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveClass('max-h-[90vh]')
    expect(dialog).not.toHaveClass(MAX_HEIGHT)
  })
})

describe('AlertDialog', () => {
  it('is never taller than the screen, and scrolls inside', () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription>Long explanation</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>
    )
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveClass(MAX_HEIGHT, 'overflow-y-auto')
    expect(dialog).toHaveClass('fixed', 'top-[50%]', 'max-w-lg', 'p-6')
  })
})
