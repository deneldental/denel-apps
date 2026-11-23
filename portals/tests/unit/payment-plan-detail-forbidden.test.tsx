/**
 * Task 8.10, fix round 1 — the payment-plan page's "no access" state, end to end through the REAL client.
 *
 * `GET /api/payment-plans/:id` answers `403 { error: 'Unauthorized' }` to a role without `payments:read`.
 * The page decides "no access" from the error text. The portal's client used to hand that bare word on,
 * and the page matched it; the client now answers its own permission sentence for a bare 403, so a page
 * that still matched the old word fell through to "Could not load this payment plan" with a Try again
 * that can never succeed. `payment-plan-detail-page.test.tsx` stubs the loader and so cannot see the
 * client at all. This file stubs only `fetch`: the page, its loader, `useApiQuery` and the client are
 * real, so it fails when what the client answers and what the page expects drift apart again.
 */
import { screen } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Heavy and not under test (it is only drawn for a plan that loads).
vi.mock('@/features/payments/components/receipt-view-dialog', () => ({
  ReceiptViewDialog: () => null,
}))

import PaymentPlanPage from '@/features/payment-plans/pages/detail'
import { renderWithRouter } from './_test-utils'

const fetchMock = vi.fn()

function serverAnswers(status: number, body: unknown) {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }))
}

function renderPage() {
  return renderWithRouter(
    <Routes>
      <Route path="/payment-plans/:id" element={<PaymentPlanPage />} />
    </Routes>,
    { initialRoute: '/payment-plans/plan-1' }
  )
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  fetchMock.mockReset()
  vi.unstubAllGlobals()
})

describe('the payment-plan page, through the real client', () => {
  it("a 403 { error: 'Unauthorized' } ends in the no-access state, with no retry", async () => {
    serverAnswers(403, { error: 'Unauthorized' })

    renderPage()

    expect(await screen.findByText("You don't have access to payment plans")).toBeInTheDocument()
    expect(
      screen.getByText('Ask an administrator to give your role access to payments.')
    ).toBeTruthy()
    expect(screen.queryByText('Could not load this payment plan')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("a 403 { error: 'Forbidden', code: 'FORBIDDEN' } is the same state", async () => {
    serverAnswers(403, { error: 'Forbidden', code: 'FORBIDDEN' })

    renderPage()

    expect(await screen.findByText("You don't have access to payment plans")).toBeInTheDocument()
  })

  it('a 404 is still "not found", and a 500 still an error with a way to try again', async () => {
    serverAnswers(404, { error: 'Payment plan not found' })
    const notFound = renderPage()
    expect(await screen.findByText('Payment plan not found')).toBeInTheDocument()
    notFound.unmount()

    serverAnswers(500, { error: 'Failed to load payment plan' })
    renderPage()
    expect(await screen.findByText('Could not load this payment plan')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})
