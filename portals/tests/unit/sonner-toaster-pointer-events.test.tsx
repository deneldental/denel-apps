/**
 * Task 8.22-A fix round 1 (review I-1) — the bell's toast can be pressed while a sheet or dialog is open.
 *
 * While a Radix modal is open it sets `pointer-events: none` on the body and gives it back to its own content
 * and overlay only. `pointer-events` is inherited, and neither sonner nor the portal gave it back to the
 * toaster, so the toaster and every toast under it (the bell's "Reviewed" button) computed `none`: the browser
 * hit-tested straight through them to the modal's full-screen overlay, a press on "Reviewed" was an outside
 * click on the sheet, the sheet closed and what was typed in it was lost, and the toast's button never fired.
 * Seen live (receptionist window, 2026-12-03): with the New Appointment sheet open `document.body`, the toaster
 * and the button all computed `pointer-events: none`, and `elementFromPoint` at the button returned the
 * sheet's overlay. So the guard in the Dialog and Sheet primitives (`ignore-toast-interaction.ts`) never saw a
 * real press.
 *
 * The toaster now asks for pointer events itself (`style={{ pointerEvents: 'auto' }}`, which sonner puts on the
 * list its toasts live in, so each toast inherits it), and the guard then keeps the press from closing the
 * modal. jsdom has no hit-testing, but it resolves the inherited `pointer-events` in `getComputedStyle`, which
 * is the very value the live check read. The real toaster, the real sonner and the real Radix modals run here.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { type ReactNode, useState } from 'react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SonnerToaster } from '@/shared/components/sonner-toaster'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/shared/components/ui/dialog'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/shared/components/ui/sheet'

afterEach(() => {
  act(() => {
    toast.dismiss()
  })
})

/** The bell's toast, as the monitor raises it: it stays until Reviewed is pressed. */
function raiseTheBell(onReviewed: () => void) {
  act(() => {
    toast.warning('Appointment in ~30 min — Efua Dankwah', {
      duration: Number.POSITIVE_INFINITY,
      dismissible: false,
      action: { label: 'Reviewed', onClick: onReviewed },
    })
  })
}

/** Found by its text: while a modal is open Radix hides everything outside it from the accessibility tree. */
const reviewedButton = () => screen.findByText('Reviewed')

/** Radix starts listening for outside pointer events one tick after the content appears. */
async function afterListenersAreSet() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const toasterList = () => document.querySelector('[data-sonner-toaster]') as HTMLElement

describe('the toaster asks for pointer events itself (I-1)', () => {
  it('the list its toasts live in carries pointer-events: auto', async () => {
    render(<SonnerToaster />)

    act(() => {
      toast('A plain toast')
    })
    await screen.findByText('A plain toast')

    expect(toasterList()).not.toBeNull()
    expect(toasterList().style.pointerEvents).toBe('auto')
  })

  it('and keeps the list that sonner builds for its own layout (the offsets and the gap are not lost)', async () => {
    render(<SonnerToaster />)

    act(() => {
      toast('A plain toast')
    })
    await screen.findByText('A plain toast')

    expect(toasterList().style.getPropertyValue('--gap')).not.toBe('')
    expect(toasterList().style.getPropertyValue('--width')).not.toBe('')
  })
})

type Modal = {
  name: string
  /** The modal as a screen draws it: open or shut by what it is told, with a field to type in. */
  render: (isOpen: boolean, onOpenChange: (open: boolean) => void) => ReactNode
}

const MODALS: Modal[] = [
  {
    name: 'Sheet',
    render: (isOpen, onOpenChange) => (
      <Sheet open={isOpen} onOpenChange={onOpenChange}>
        <SheetContent>
          <SheetTitle>New appointment</SheetTitle>
          <SheetDescription>Typed text lives here</SheetDescription>
          <input aria-label="Typed text" defaultValue="" />
        </SheetContent>
      </Sheet>
    ),
  },
  {
    name: 'Dialog',
    render: (isOpen, onOpenChange) => (
      <Dialog open={isOpen} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Appointment Details</DialogTitle>
          <DialogDescription>Typed text lives here</DialogDescription>
          <input aria-label="Typed text" defaultValue="" />
        </DialogContent>
      </Dialog>
    ),
  },
]

/**
 * A screen that keeps its modal open in its own state, as every real one does: when the modal asks to close
 * (an outside press, the way the live bug closed it) the screen shuts it, and what was typed in it goes with it.
 * A modal held open by a constant would keep its text whatever it was asked, and prove nothing about it.
 */
function ModalScreen({
  modal,
  onOpenChange,
  children,
}: {
  modal: Modal
  onOpenChange: (open: boolean) => void
  children?: ReactNode
}) {
  const [isOpen, setIsOpen] = useState(true)
  return (
    <>
      {modal.render(isOpen, (next) => {
        onOpenChange(next)
        setIsOpen(next)
      })}
      {children}
    </>
  )
}

describe.each(MODALS)('a $name is open and the bell toast is on screen (I-1)', (modal) => {
  it('the modal cuts the page off from pointer events, and the toast is not cut off with it', async () => {
    render(
      <>
        <SonnerToaster />
        <ModalScreen modal={modal} onOpenChange={vi.fn()} />
      </>
    )
    // What Radix does to the page, and what the live check read on the body.
    expect(getComputedStyle(document.body).pointerEvents).toBe('none')

    raiseTheBell(vi.fn())
    const button = await reviewedButton()

    // The live check read `none` on the toaster and on this button, and the overlay at the button's point.
    expect(getComputedStyle(toasterList()).pointerEvents).toBe('auto')
    expect(getComputedStyle(button).pointerEvents).toBe('auto')
  })

  it('pressing Reviewed runs the toast’s action and leaves the modal, and what was typed, open', async () => {
    const onOpenChange = vi.fn()
    const onReviewed = vi.fn()
    render(
      <>
        <SonnerToaster />
        <ModalScreen modal={modal} onOpenChange={onOpenChange} />
      </>
    )
    await afterListenersAreSet()
    fireEvent.change(screen.getByLabelText('Typed text'), {
      target: { value: 'Patient is running late' },
    })
    raiseTheBell(onReviewed)
    const button = await reviewedButton()

    // A real press: the pointer goes down, then the click.
    fireEvent.pointerDown(button)
    fireEvent.click(button)

    expect(onReviewed).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // What was typed is still in the very field it was typed in (the live bug lost it with the sheet).
    expect(screen.getByLabelText('Typed text')).toHaveValue('Patient is running late')
    // The toast went away, as a press on Reviewed does.
    await waitFor(() => expect(screen.queryByText('Reviewed')).not.toBeInTheDocument())
  })

  it('a press anywhere else outside still closes the modal, and what was typed goes with it', async () => {
    const onOpenChange = vi.fn()
    render(
      <>
        <SonnerToaster />
        <ModalScreen modal={modal} onOpenChange={onOpenChange}>
          <div data-testid="elsewhere">somewhere else on the page</div>
        </ModalScreen>
      </>
    )
    await afterListenersAreSet()
    fireEvent.change(screen.getByLabelText('Typed text'), {
      target: { value: 'Patient is running late' },
    })
    raiseTheBell(vi.fn())
    await reviewedButton()

    fireEvent.pointerDown(screen.getByTestId('elsewhere'))

    expect(onOpenChange).toHaveBeenCalledWith(false)
    // The contrast with the test above: here the modal really is dismissed, so the guard is not a blanket.
    await waitFor(() => expect(screen.queryByLabelText('Typed text')).not.toBeInTheDocument())
  })
})
