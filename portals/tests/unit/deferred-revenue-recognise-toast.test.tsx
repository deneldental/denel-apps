/**
 * Task 8.20-C2 — the deferred-revenue page's success toast names the amount that was recognised.
 *
 * The recognise dialog's Amount box is CEDIS: `openLine` seeds it from `remainingDeferred / 100` and
 * `onRecognize` posts `cedisToCents(amount)`. The toast after a successful recognition fed that same
 * typed text to `formatCurrency`, which takes CENTS, so recognising GH₵500.00 said "Recognised GH₵5.00"
 * while the journal entry was posted for 50000 pesewas (the wallet top-up dialog's P2-154, same class).
 * The toast now formats the amount the mutation posts.
 *
 * The page is real; its network calls and the toast are stubbed.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/deferred-revenue', () => ({
  listDeferredLines: vi.fn(),
  listLineEvents: vi.fn(),
  recognizeRevenue: vi.fn(),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { toast } from 'sonner'
import DeferredRevenuePage from '@/features/deferred-revenue/pages/index'
import {
  type DeferredRevenueEvent,
  type DeferredRevenueLine,
  listDeferredLines,
  listLineEvents,
  recognizeRevenue,
} from '@/lib/actions/deferred-revenue'
import { formatCurrency } from '@/shared/utils/currency'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter, settled } from './_test-utils'

beforeAll(installRadixPolyfills)

/** GHS 1,200.00 invoiced, GHS 700.00 recognised, so GHS 500.00 (50000 pesewas) is still deferred. */
const LINE: DeferredRevenueLine = {
  invoiceLineId: 'line-1',
  invoiceId: 'inv-1',
  invoiceNumber: 'INV-0042',
  patientId: 'pat-1',
  description: 'Orthodontic treatment',
  lineAfterDiscount: 120000,
  recognizedAmount: 70000,
  remainingDeferred: 50000,
  revenueAccountCode: '4100',
  revenueAccountName: 'Treatment Revenue',
}

const EVENT: DeferredRevenueEvent = {
  id: 'ev-1',
  invoiceLineId: 'line-1',
  amount: 50000,
  trigger: 'manual',
  milestoneRef: null,
  recognizedAt: '2026-11-23T09:00:00.000Z',
  recognizedBy: 'u-1',
  journalEntryId: 'je-1',
  notes: null,
  reversed: null,
}

beforeEach(() => {
  vi.mocked(listLineEvents).mockResolvedValue({ success: true, data: [], error: undefined })
  vi.mocked(recognizeRevenue).mockResolvedValue({
    success: true,
    data: {
      event: EVENT,
      journalEntry: { id: 'je-1', entryNumber: 'JE-0007' },
      remainingDeferred: '0',
    },
  })
})
afterEach(() => vi.resetAllMocks())

/** The page with `line` listed, and its Recognise dialog open on that line. */
async function openRecognise(line: DeferredRevenueLine = LINE) {
  vi.mocked(listDeferredLines).mockResolvedValue({ success: true, data: [line], error: undefined })
  const { queryClient } = renderWithRouter(<DeferredRevenuePage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Recognise' }))
  const dialog = await screen.findByRole('dialog')
  return { queryClient, dialog }
}

const amountBox = (dialog: HTMLElement) => within(dialog).getByRole('spinbutton')
const confirm = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Recognise' })

/** What the success toast said: it is raised once, after the server accepted the recognition. */
async function toastSaid(): Promise<string> {
  await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
  return vi.mocked(toast.success).mock.calls[0][0] as string
}

describe('the deferred-revenue success toast', () => {
  it('recognising the seeded amount: the box holds 500.00, 50000 pesewas are posted and the toast says GH₵500.00, not GH₵5.00', async () => {
    const { queryClient, dialog } = await openRecognise()
    // The box is cedis: the line has GH₵500.00 deferred (50000 pesewas) and the box starts at 500.00.
    expect(amountBox(dialog)).toHaveValue(500)

    fireEvent.click(confirm(dialog))

    const said = await toastSaid()
    expect(said).toContain('GH₵500.00')
    expect(said).not.toContain('GH₵5.00')
    expect(said).toContain('JE-0007')
    // What is posted does not change: whole pesewas, the dialog's other fields as they were.
    expect(recognizeRevenue).toHaveBeenCalledTimes(1)
    expect(recognizeRevenue).toHaveBeenCalledWith('line-1', {
      amount: 50000,
      trigger: 'manual',
      milestoneRef: null,
      notes: null,
    })
    expect(toast.error).not.toHaveBeenCalled()
    await settled(queryClient, listDeferredLines)
  })

  it.each([
    // [what the line still has deferred, what is typed in the box, pesewas posted, what the toast says]
    [50000, '500.00', 50000, 'GH₵500.00'],
    [50000, '125.5', 12550, 'GH₵125.50'],
    [50000, '0.5', 50, 'GH₵0.50'],
    [250000, '1234.56', 123456, 'GH₵1,234.56'],
  ])('a line with %s pesewas deferred, typing %s: posts %s pesewas and the toast says %s', async (remaining, typed, pesewas, said) => {
    const { queryClient, dialog } = await openRecognise({ ...LINE, remainingDeferred: remaining })

    fireEvent.change(amountBox(dialog), { target: { value: typed } })
    fireEvent.click(confirm(dialog))

    const toastText = await toastSaid()
    expect(toastText).toContain(said)
    // The toast used to read the typed cedis as pesewas: this is the figure it printed.
    expect(toastText).not.toContain(formatCurrency(Number(typed)))
    expect(recognizeRevenue).toHaveBeenCalledTimes(1)
    expect(vi.mocked(recognizeRevenue).mock.calls[0][1]).toMatchObject({ amount: pesewas })
    await settled(queryClient, listDeferredLines)
  })
})
