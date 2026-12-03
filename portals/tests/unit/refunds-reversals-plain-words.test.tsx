/**
 * Task 8.22-E-4 (P2-222) — the Refunds & Reversals page and the Reverse payment box speak plain words, and
 * only about what the signed-in role can do.
 *
 * Seen live as the receptionist: the page said "Three ways to give money back or undo a charge ... each posts
 * the correct accounting entry" above TWO tabs (Deposit refunds, Payment reversals: Credit notes & voids is the
 * administrator's), and the Reverse payment box said "Posts a reversing journal entry and rolls back the
 * invoice balance(s) ... until an administrator voids it (Refunds & Reversals -> Credit notes & voids -> Void)",
 * a pointer to a tab she cannot see.
 *
 * The sentence under the title is now built from the tabs the role is shown, and names them. Neither the page,
 * the Payment reversals tab nor the box says "journal entry" or "accounting entry". The box says what happens
 * to the patient and the invoice, and what to do if the invoice itself was a mistake: an administrator is
 * asked (reception), or the tab that does it is named (the administrator, who can see it).
 *
 * The page and the dialog are real; the server is stubbed.
 */
import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const who = vi.hoisted(() => ({ isAdmin: false }))
vi.mock('@/lib/permissions-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions-context')>()),
  usePermissions: () => ({ isAdmin: who.isAdmin }),
  useCan: () => true,
}))
vi.mock('@/lib/actions/payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/payments')>()),
  getPayments: vi.fn(),
  reversePayment: vi.fn(),
}))
vi.mock('@/lib/actions/payments-v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/payments-v2')>()),
  getPatientsWithCredit: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/actions/invoices-v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/invoices-v2')>()),
  listInvoices: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { ReversePaymentDialog } from '@/features/payments/components/reverse-payment-dialog'
import RefundsPage from '@/features/payments/pages/refunds'
import { refundWaysSentence } from '@/features/payments/refund-ways'
import { getPayments } from '@/lib/actions/payments'
import { formatCurrency } from '@/shared/utils/currency'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
beforeEach(() => {
  who.isAdmin = false
  vi.mocked(getPayments).mockResolvedValue({
    success: true,
    data: [
      {
        id: 'pay-7',
        paymentNumber: 'PMT-2026-000007',
        amount: 20000,
        method: 'cash',
        status: 'posted',
        direction: 'incoming',
        createdAt: '2026-12-03T09:00:00Z',
        patient: { id: 'pat-7', name: 'Ama Mensah' },
      },
    ],
  } as never)
})
afterEach(() => vi.clearAllMocks())

/** The sentence under the page title. */
const intro = () => screen.getByRole('heading', { level: 1 }).parentElement as HTMLElement

/** The page, drawn and its first tab loaded (the Deposit refunds list answers empty). */
async function showPage() {
  renderWithRouter(<RefundsPage />)
  await screen.findByText(/no patients with refundable credit/i)
}

describe('refundWaysSentence', () => {
  it('counts and names two tabs', () => {
    expect(refundWaysSentence(['Deposit refunds', 'Payment reversals'])).toBe(
      'Two ways to give money back or undo a charge: Deposit refunds and Payment reversals. Pick the one that matches the situation.'
    )
  })

  it('counts and names three tabs', () => {
    expect(
      refundWaysSentence(['Deposit refunds', 'Payment reversals', 'Credit notes & voids'])
    ).toBe(
      'Three ways to give money back or undo a charge: Deposit refunds, Payment reversals and Credit notes & voids. Pick the one that matches the situation.'
    )
  })

  it('says one way for one tab', () => {
    expect(refundWaysSentence(['Payment reversals'])).toMatch(/^One way to give money back/)
  })
})

describe('the page, as the receptionist', () => {
  it('says "Two ways", names the two tabs she is shown, and never the third', async () => {
    await showPage()

    const text = intro().textContent ?? ''
    expect(text).toContain('Two ways to give money back or undo a charge')
    expect(text).toContain('Deposit refunds and Payment reversals')
    expect(text).not.toContain('Three ways')
    expect(text).not.toContain('Credit notes')
    // The sentence and the tabs agree.
    expect(screen.getAllByRole('tab')).toHaveLength(2)
  })

  it('does not speak of accounting entries', async () => {
    await showPage()

    expect(intro().textContent).not.toMatch(/accounting|journal/i)
  })
})

describe('the page, as an administrator', () => {
  it('says "Three ways" and names all three tabs', async () => {
    who.isAdmin = true
    await showPage()

    const text = intro().textContent ?? ''
    expect(text).toContain('Three ways to give money back or undo a charge')
    expect(text).toContain('Deposit refunds, Payment reversals and Credit notes & voids')
    expect(screen.getAllByRole('tab')).toHaveLength(3)
    expect(text).not.toMatch(/accounting|journal/i)
  })
})

describe('the Payment reversals tab', () => {
  async function openTab() {
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Payment reversals' }), {
      button: 0,
    })
    return screen.findByText(/Posted patient payments\./)
  }

  it('says in plain words what a reversal does, with no journal entry', async () => {
    renderWithRouter(<RefundsPage />)
    const text = await openTab()

    // Conditional (fix round 1, M-9): a payment that paid no invoice (a wallet top-up, a deposit) names none.
    expect(text).toHaveTextContent(
      /if it paid an invoice, the invoice goes back to what the patient still owes/i
    )
    expect(text).not.toHaveTextContent(/the invoice it paid goes back/i)
    expect(text).toHaveTextContent(/reversed/)
    expect(text).toHaveTextContent(
      /A payment made from the patient.s credit gives that credit back/i
    )
    expect(text).toHaveTextContent(/any other payment also takes back the credit it created/i)
    expect(text).not.toHaveTextContent(/journal/i)
  })

  it('points the receptionist at no tab she cannot see', async () => {
    renderWithRouter(<RefundsPage />)
    const text = await openTab()

    expect(text).not.toHaveTextContent(/credit note/i)
  })

  it('tells an administrator where to reduce what a patient owes instead', async () => {
    who.isAdmin = true
    renderWithRouter(<RefundsPage />)
    const text = await openTab()

    expect(text).toHaveTextContent(/credit notes? & voids/i)
    expect(text).not.toHaveTextContent(/journal/i)
  })
})

describe('the Reverse payment box', () => {
  function mount() {
    return renderWithRouter(
      <ReversePaymentDialog
        open
        onOpenChange={() => {}}
        paymentId="pay-1"
        paymentLabel="PMT-0001"
        amount={10000}
      />
    )
  }
  const box = () => screen.getByRole('dialog')

  it('says the payment is cancelled, by how much, and that, if it paid an invoice, the invoice goes back to what the patient owes', () => {
    mount()

    expect(box()).toHaveTextContent(`The payment is cancelled, undoing ${formatCurrency(10000)}.`)
    // Conditional (fix round 1, M-9): a payment that paid no invoice (a wallet top-up, a deposit) must not
    // be told it paid one.
    expect(box()).toHaveTextContent(
      'If it paid an invoice, the invoice goes back to what the patient still owes.'
    )
    expect(box().textContent).not.toMatch(/the invoice it paid goes back/i)
    expect(box()).toHaveTextContent('This cannot be undone.')
  })

  it('has no "journal entry" and no talk of accounting', () => {
    mount()

    expect(box().textContent).not.toMatch(/journal|accounting|ledger entry/i)
  })

  it('still says what happens to the patient’s credit', () => {
    mount()

    expect(box()).toHaveTextContent(
      /A payment made from the patient.s credit gives that credit back/i
    )
    expect(box()).toHaveTextContent(/any other payment also takes back the credit it created/i)
  })

  it('leaves the amount out of the sentence when it is not known', () => {
    renderWithRouter(
      <ReversePaymentDialog open onOpenChange={() => {}} paymentId="pay-1" amount={null} />
    )

    expect(box()).toHaveTextContent('The payment is cancelled.')
  })

  it('asks the receptionist to have an administrator cancel the invoice, and names no tab', () => {
    mount()

    expect(box()).toHaveTextContent(
      'If the invoice itself was a mistake, ask an administrator to cancel it.'
    )
    expect(box().textContent).not.toContain('Credit notes')
    expect(box().textContent).not.toContain('→')
  })

  it('names the tab that cancels an invoice, for the administrator who can see it', () => {
    who.isAdmin = true
    mount()

    expect(box()).toHaveTextContent('Refunds & Reversals → Credit notes & voids')
    expect(box().textContent).not.toMatch(/ask an administrator/i)
  })

  it('still asks for a reason before it reverses', async () => {
    mount()
    const user = userEvent.setup()

    expect(screen.getByRole('button', { name: 'Reverse payment' })).toBeDisabled()
    await user.type(screen.getByLabelText('Reason'), 'Wrong patient')
    expect(screen.getByRole('button', { name: 'Reverse payment' })).toBeEnabled()
  })
})
