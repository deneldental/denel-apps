/**
 * P2-147 — the "Submit Daily Report" sheet asks "Discard unsaved changes?" only when there is real work.
 *
 * It used to call itself changed the moment it opened (the form loads its figures at once), so closing a
 * sheet nobody had touched asked a question. The form now tells the sheet whether the person has put
 * anything in (`onDirtyChange`; what counts is `dailyReportHasWork`, tested on its own), and the sheet
 * asks only then. Here the form is a stand-in that reports whatever a test tells it to, so these are the
 * sheet's own rules; `daily-report-form-work.test.tsx` runs the real form through the real sheet.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/actions/reports', () => ({ createDailyReport: vi.fn() }))
vi.mock('@/features/products/hooks/use-today-sales-cart', () => ({
  todaySalesCart: { clearForDay: vi.fn() },
}))
vi.mock('@/features/reports/components/daily-report-form', () => ({
  DailyReportForm: (props: {
    onSubmit?: (payload: unknown) => void
    onDirtyChange?: (hasWork: boolean) => void
  }) => (
    <div>
      <button type="button" onClick={() => props.onDirtyChange?.(true)}>
        stand-in: the person types
      </button>
      <button type="button" onClick={() => props.onDirtyChange?.(false)}>
        stand-in: the person clears it again
      </button>
      <button
        type="button"
        onClick={() => props.onSubmit?.({ reportDate: new Date('2026-11-23') })}
      >
        stand-in: submit
      </button>
    </div>
  ),
}))

import { toast } from 'sonner'
import { todaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import { AddReportSheet } from '@/features/reports/components/add-report-sheet'
import { createDailyReport } from '@/lib/actions/reports'
import { browserAsks } from './_browser-asks'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

const DIALOG_TITLE = 'Discard unsaved changes?'

function mount(open = true) {
  const onOpenChange = vi.fn()
  const onSuccess = vi.fn()
  const sheet = (isOpen: boolean) => (
    <AddReportSheet
      open={isOpen}
      onOpenChange={onOpenChange}
      onSuccess={onSuccess}
      submittedBy="Ama"
    />
  )
  const view = renderWithRouter(sheet(open))
  return { onOpenChange, onSuccess, setOpen: (isOpen: boolean) => view.rerender(sheet(isOpen)) }
}

const press = (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(screen.getByRole('button', { name }))

describe('the sheet asks only about real work', () => {
  it('closes at once, with no question, when nothing has been put in', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = mount()

    await press(user, 'Close')

    expect(onOpenChange).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument()
  })

  it('asks first once the form says there is work, in the words it always used', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = mount()
    await press(user, 'stand-in: the person types')

    await press(user, 'Close')

    expect(await screen.findByText(DIALOG_TITLE)).toBeInTheDocument()
    expect(
      screen.getByText(
        'You have an unsaved daily report in progress. If you leave now, all entries will be lost.'
      )
    ).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('Keep editing keeps the sheet open; Discard closes it', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = mount()
    await press(user, 'stand-in: the person types')
    await press(user, 'Close')
    await screen.findByText(DIALOG_TITLE)

    await press(user, 'Keep editing')
    await waitFor(() => expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument())
    expect(onOpenChange).not.toHaveBeenCalled()

    await press(user, 'Close')
    await screen.findByText(DIALOG_TITLE)
    await press(user, 'Discard')

    expect(onOpenChange).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('stops asking when the form says the work is gone again', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = mount()
    await press(user, 'stand-in: the person types')
    await press(user, 'stand-in: the person clears it again')

    await press(user, 'Close')

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument()
  })

  it('a sheet that was closed and opened again starts with no work', async () => {
    const user = userEvent.setup()
    const { onOpenChange, setOpen } = mount()
    await press(user, 'stand-in: the person types')

    setOpen(false)
    setOpen(true)
    await press(user, 'Close')

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument()
  })
})

// Task 8.20-C (the review's M7): the browser's own "Leave site?" prompt was switched off for this sheet,
// because the old dirty flag was always true and would have nagged an untouched one. The flag is exact now,
// so the prompt is armed exactly when there is real work: refreshing or closing the tab with typed figures
// no longer loses them without a word.
describe('the browser asks "Leave site?" exactly when there is real work', () => {
  it('an untouched sheet does not make the browser ask', () => {
    mount()

    expect(browserAsks()).toBe(false)
  })

  it('work makes it ask, and the work gone again makes it stop', async () => {
    const user = userEvent.setup()
    mount()

    await press(user, 'stand-in: the person types')
    expect(browserAsks()).toBe(true)

    await press(user, 'stand-in: the person clears it again')
    expect(browserAsks()).toBe(false)
  })

  it('a sheet that was closed with work in it does not make the browser ask', async () => {
    const user = userEvent.setup()
    const { setOpen } = mount()
    await press(user, 'stand-in: the person types')
    expect(browserAsks()).toBe(true)

    setOpen(false)

    expect(browserAsks()).toBe(false)
  })

  it('a submit that went through leaves nothing to lose', async () => {
    const user = userEvent.setup()
    vi.mocked(createDailyReport).mockResolvedValue({ success: true } as never)
    const { onSuccess } = mount()
    await press(user, 'stand-in: the person types')
    expect(browserAsks()).toBe(true)

    await press(user, 'stand-in: submit')
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))

    // The harness keeps the sheet open, and the saved report is not asked about.
    expect(browserAsks()).toBe(false)
  })

  it('a submit that failed keeps the work, so the browser still asks', async () => {
    const user = userEvent.setup()
    vi.mocked(createDailyReport).mockResolvedValue({
      success: false,
      error: 'The totals moved. Reload the figures.',
    } as never)
    mount()
    await press(user, 'stand-in: the person types')

    await press(user, 'stand-in: submit')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('The totals moved. Reload the figures.')
    )

    expect(browserAsks()).toBe(true)
  })
})

describe('submitting', () => {
  it('after a submit that went through, nothing is asked: the work is saved', async () => {
    const user = userEvent.setup()
    vi.mocked(createDailyReport).mockResolvedValue({ success: true } as never)
    const { onOpenChange, onSuccess } = mount()
    await press(user, 'stand-in: the person types')

    await press(user, 'stand-in: submit')
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledWith('Report submitted successfully.')
    // Asked to empty the draft of the day the report was for (the store empties it only if it is that day's).
    expect(todaySalesCart.clearForDay).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // The harness keeps the sheet open (its parent ignores onOpenChange): a later close is still not asked.
    await press(user, 'Close')
    expect(screen.queryByText(DIALOG_TITLE)).not.toBeInTheDocument()
    expect(onOpenChange).toHaveBeenCalledTimes(2)
  })

  it('a submit that failed keeps the work, so closing still asks', async () => {
    const user = userEvent.setup()
    vi.mocked(createDailyReport).mockResolvedValue({
      success: false,
      error: 'The totals moved. Reload the figures.',
    } as never)
    const { onOpenChange, onSuccess } = mount()
    await press(user, 'stand-in: the person types')

    await press(user, 'stand-in: submit')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('The totals moved. Reload the figures.')
    )
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()

    await press(user, 'Close')
    expect(await screen.findByText(DIALOG_TITLE)).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})
