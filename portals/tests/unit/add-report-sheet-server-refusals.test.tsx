/**
 * Task 8.21-D2 (P2-177, review of D1) — the server's refusals of the daily report reach the screen as its own
 * sentences.
 *
 * `POST /api/reports` now checks the retail part of a report before it writes anything and answers a refusal
 * as a plain sentence: four 400s (not enough stock of a product, a product no longer sold, a line for a
 * product that is gone from the catalogue, a restock that names no item in stock) and a 409 when the books
 * cannot take the day's sales, besides the 409 for a till that moved. The sheet shows each exactly as the
 * server wrote it (`surfaceApiError`), keeps itself open with the person's work in it, and does not empty
 * today's sales draft: the report was not made. Nor does a report for ANOTHER day (an administrator's late
 * report) empty today's draft: it never held the draft's lines.
 *
 * Here the sheet, the report action and the portal's API client are real, so what is pinned is the whole
 * path from the answer's body to the toast; only the network answer, the form (a stand-in that submits a
 * report) and the toast are stubbed.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
// The day the stand-in's report is for: today unless a test says another (the form sends the day's local midnight).
const report = vi.hoisted(() => ({ day: new Date() }))
vi.mock('@/features/reports/components/daily-report-form', () => ({
  DailyReportForm: (props: { onSubmit?: (payload: unknown) => void }) => (
    <button
      type="button"
      onClick={() =>
        props.onSubmit?.({
          reportDate: report.day,
          productsSold: [{ id: 'p-floss', quantity: 20 }],
        })
      }
    >
      stand-in: submit
    </button>
  ),
}))

import { toast } from 'sonner'
import { clearTodaySalesCart, todaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import { AddReportSheet } from '@/features/reports/components/add-report-sheet'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

/** The network: the CSRF token the client asks for first, then the report's answer. */
function serverAnswers(status: number, body: unknown) {
  const respond = (code: number, payload: unknown) => ({
    ok: code < 400,
    status: code,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      String(url).endsWith('/api/csrf') ? respond(200, { token: 'csrf' }) : respond(status, body)
    )
  )
}

beforeEach(() => {
  report.day = new Date()
  localStorage.clear()
  clearTodaySalesCart()
  // The person's sales draft for the day: the report is made from it.
  todaySalesCart.setOwner('u1')
  todaySalesCart.add({ productId: 'p-floss', name: 'W10 Floss 50 m', unitPrice: 1000 })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  localStorage.clear()
  clearTodaySalesCart()
})

describe('what the server says about a report it will not make', () => {
  it.each([
    [400, 'Not enough stock of "W10 Floss 50 m": 18 available, 20 asked.'],
    [400, 'The product "W10 Floss 50 m" is no longer sold.'],
    [400, 'A product in this report is no longer sold. Remove it and submit again.'],
    [400, 'The restock of "Gloves" names no item in stock: remove it or pick the item.'],
    [
      409,
      'The store sales could not be put on the books (the accounting month is closed). Nothing was saved.',
    ],
    [409, 'A payment was recorded while you were filling the report. Reload the figures.'],
  ])('%i: shows it as it is, and keeps the report and the draft: %s', async (status, sentence) => {
    serverAnswers(status, { error: sentence })
    const onSuccess = vi.fn()
    const onOpenChange = vi.fn()
    renderWithRouter(
      <AddReportSheet open onOpenChange={onOpenChange} onSuccess={onSuccess} submittedBy="Ama" />
    )

    await userEvent.setup().click(screen.getByRole('button', { name: 'stand-in: submit' }))

    // The server's sentence, not a generic one and not a status.
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
    // The report was not made: the sheet stays, and today's sales draft is not emptied.
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(todaySalesCart.getQuantity('p-floss')).toBe(1)
  })

  it('a report that went through is told so and empties the draft (the other side of the same rule)', async () => {
    serverAnswers(200, { success: true, data: { id: 'r1' } })
    const onSuccess = vi.fn()
    renderWithRouter(
      <AddReportSheet open onOpenChange={vi.fn()} onSuccess={onSuccess} submittedBy="Ama" />
    )

    await userEvent.setup().click(screen.getByRole('button', { name: 'stand-in: submit' }))

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledWith('Report submitted successfully.')
    expect(toast.error).not.toHaveBeenCalled()
    expect(todaySalesCart.getQuantity('p-floss')).toBe(0)
  })

  // P2-179: the report for a past day (an administrator's missed report) was not made from today's draft, so
  // it must not throw the draft away.
  it('a report for a PAST day went through and keeps today’s draft', async () => {
    serverAnswers(200, { success: true, data: { id: 'r1' } })
    report.day = new Date(Date.now() - 24 * 60 * 60 * 1000)
    const onSuccess = vi.fn()
    renderWithRouter(
      <AddReportSheet open onOpenChange={vi.fn()} onSuccess={onSuccess} submittedBy="Ama" />
    )

    await userEvent.setup().click(screen.getByRole('button', { name: 'stand-in: submit' }))

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(toast.success).toHaveBeenCalledWith('Report submitted successfully.')
    expect(todaySalesCart.getQuantity('p-floss')).toBe(1)
  })
})
