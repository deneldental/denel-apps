/**
 * Task 8.22-C fix round 1 (review Minor 7) — the question of reception's Activity list cannot be closed under a
 * request that is on its way.
 *
 * `ConfirmActionDialog` asks Mark completed and Cancel Estimate. While the answer is being sent (`busy`) both
 * answers are off, and Escape or a press outside must not close the question either: a closed question would
 * hide a request still in flight, and the refusal that may come back (the question stays open on one) would
 * have nowhere to be read. The rule had a test only through the lens, and none for Escape or the outside press.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ConfirmActionDialog } from '@/features/activity/components/confirm-action-dialog'
import { installRadixPolyfills } from './_service-lines-kit'

beforeAll(installRadixPolyfills)
afterEach(() => vi.clearAllMocks())

function mount(props: { busy?: boolean; destructive?: boolean } = {}) {
  const onOpenChange = vi.fn()
  const onConfirm = vi.fn()
  render(
    <ConfirmActionDialog
      open
      onOpenChange={onOpenChange}
      title="Cancel this estimate?"
      description="The doctor's estimate is withdrawn."
      keepLabel="Keep"
      confirmLabel="Cancel estimate"
      onConfirm={onConfirm}
      {...props}
    />
  )
  return { onOpenChange, onConfirm }
}

/** Radix listens for a press outside from the next turn of the event loop. */
const settle = () =>
  act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })

describe('the question, idle', () => {
  it('shows its words and its two answers; Keep closes it, the other answer confirms', async () => {
    const { onOpenChange, onConfirm } = mount()

    expect(screen.getByText('Cancel this estimate?')).toBeInTheDocument()
    expect(screen.getByText("The doctor's estimate is withdrawn.")).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onConfirm).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel estimate' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('Escape closes it', async () => {
    const { onOpenChange } = mount()
    await settle()

    fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('a press outside it closes it', async () => {
    const { onOpenChange } = mount()
    await settle()

    fireEvent.pointerDown(document.body)

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe('the question, while the request is on its way (busy)', () => {
  it('both answers are off', () => {
    mount({ busy: true })

    expect(screen.getByRole('button', { name: 'Keep' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel estimate' })).toBeDisabled()
  })

  it('Escape does not close it', async () => {
    const { onOpenChange } = mount({ busy: true })
    await settle()

    fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('Cancel this estimate?')).toBeInTheDocument()
  })

  it('a press outside it does not close it', async () => {
    const { onOpenChange } = mount({ busy: true })
    await settle()

    fireEvent.pointerDown(document.body)

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('Cancel this estimate?')).toBeInTheDocument()
  })
})
