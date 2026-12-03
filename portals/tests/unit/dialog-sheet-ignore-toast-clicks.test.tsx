/**
 * Task 8.22-A (P2-201) — pressing a toast's button must not close the sheet or dialog that is open.
 *
 * The bell's "Appointment in ~30 min" toast has a Reviewed button. A Radix dialog closes on a pointer-down
 * outside its content, and the toaster is rendered at the app's root, outside every dialog, so pressing
 * Reviewed while a sheet was open CLOSED the sheet and threw away what had been typed in it.
 *
 * The portal's Dialog and Sheet content ignore a pointer or focus interaction that starts inside a toast
 * (`[data-sonner-toast]` or `[data-sonner-toaster]`), once, in the primitive, so every sheet and dialog is
 * covered. An outside click anywhere else still closes them, and a caller's own `onInteractOutside` /
 * `onPointerDownOutside` is still called, and still decides when it prevents the close.
 *
 * Alert dialogs cannot be dismissed from outside at all (Radix prevents it), so they are not changed: the
 * last block says so with a test.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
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
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/shared/components/ui/sheet'

/** What sonner draws: a list at the app's root, one item per toast. It is never inside a dialog. */
function Toast() {
  return (
    <ol data-sonner-toaster>
      <li data-sonner-toast>
        <button type="button">Reviewed</button>
      </li>
    </ol>
  )
}

/** The page behind the dialog: a toast, and something that is not one. */
function Page({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <Toast />
      <div data-testid="elsewhere">somewhere else on the page</div>
    </>
  )
}

/** The toast's button, found by its text: while a modal is open Radix hides everything outside it from the accessibility tree. */
const toastButton = () => screen.getByText('Reviewed')

/** Radix starts listening for outside pointer events one tick after the content appears. */
async function afterListenersAreSet() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

type OutsideHandlers = {
  onInteractOutside?: (event: Event) => void
  onPointerDownOutside?: (event: Event) => void
}

const SURFACES = [
  {
    name: 'Dialog',
    open: async (onOpenChange: (open: boolean) => void, handlers: OutsideHandlers = {}) => {
      render(
        <Page>
          <Dialog open onOpenChange={onOpenChange}>
            <DialogContent {...handlers}>
              <DialogTitle>Edit visit</DialogTitle>
              <DialogDescription>Typed text lives here</DialogDescription>
            </DialogContent>
          </Dialog>
        </Page>
      )
      await afterListenersAreSet()
    },
  },
  {
    name: 'Sheet',
    open: async (onOpenChange: (open: boolean) => void, handlers: OutsideHandlers = {}) => {
      render(
        <Page>
          <Sheet open onOpenChange={onOpenChange}>
            <SheetContent {...handlers}>
              <SheetTitle>Add patient</SheetTitle>
              <SheetDescription>Typed text lives here</SheetDescription>
            </SheetContent>
          </Sheet>
        </Page>
      )
      await afterListenersAreSet()
    },
  },
]

describe.each(SURFACES)('a $name and a toast (P2-201)', ({ open }) => {
  it("pressing a toast's button leaves the content open", async () => {
    const onOpenChange = vi.fn()
    await open(onOpenChange)

    fireEvent.pointerDown(toastButton())

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('so does pressing the toaster itself, between two toasts', async () => {
    const onOpenChange = vi.fn()
    await open(onOpenChange)

    fireEvent.pointerDown(document.querySelector('[data-sonner-toaster]') as Element)
    fireEvent.pointerDown(document.querySelector('[data-sonner-toast]') as Element)

    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('a click anywhere else outside still closes it', async () => {
    const onOpenChange = vi.fn()
    await open(onOpenChange)

    fireEvent.pointerDown(screen.getByTestId('elsewhere'))

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("the caller's own handlers are still called, for a toast and for anything else", async () => {
    const onOpenChange = vi.fn()
    const onInteractOutside = vi.fn()
    const onPointerDownOutside = vi.fn()
    await open(onOpenChange, { onInteractOutside, onPointerDownOutside })

    fireEvent.pointerDown(toastButton())
    expect(onInteractOutside).toHaveBeenCalledTimes(1)
    expect(onPointerDownOutside).toHaveBeenCalledTimes(1)

    fireEvent.pointerDown(screen.getByTestId('elsewhere'))
    expect(onInteractOutside).toHaveBeenCalledTimes(2)
    expect(onPointerDownOutside).toHaveBeenCalledTimes(2)
  })

  it('a caller that prevents the close itself still keeps it open for a click elsewhere', async () => {
    const onOpenChange = vi.fn()
    await open(onOpenChange, { onInteractOutside: (event) => event.preventDefault() })

    fireEvent.pointerDown(screen.getByTestId('elsewhere'))

    expect(onOpenChange).not.toHaveBeenCalled()
  })
})

describe('an alert dialog needs no guard (P2-201)', () => {
  it('Radix never lets an outside press dismiss it, a toast or anything else', async () => {
    const onOpenChange = vi.fn()
    render(
      <Page>
        <AlertDialog open onOpenChange={onOpenChange}>
          <AlertDialogContent>
            <AlertDialogTitle>Delete the record?</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
          </AlertDialogContent>
        </AlertDialog>
      </Page>
    )
    await afterListenersAreSet()

    fireEvent.pointerDown(toastButton())
    fireEvent.pointerDown(screen.getByTestId('elsewhere'))

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })
})
