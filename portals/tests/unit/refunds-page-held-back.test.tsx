/**
 * Task 8.18 (P2-81a) — the Deposit refunds list says what is held back.
 *
 * `GET /api/payments/patients-with-credit` lists only patients with REFUNDABLE credit, and its
 * `depositBalance` is that refundable figure (the wallet less credit an unpaid insurance claim put there:
 * `heldBack`). A row whose patient has a claim that the insurer has not paid yet carries a small muted note
 * with the held-back figure; a patient with no claim (or an answer from an older server with no `heldBack`)
 * shows exactly what it showed before. The page is real; the network is stubbed.
 */
import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/payments')>()),
  getPayments: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/actions/payments-v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/payments-v2')>()),
  getPatientsWithCredit: vi.fn(),
}))
vi.mock('@/lib/permissions-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions-context')>()),
  usePermissions: () => ({ isAdmin: false }),
  useCan: () => true,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import RefundsPage from '@/features/payments/pages/refunds'
import { getPatientsWithCredit } from '@/lib/actions/payments-v2'
import { formatCurrency } from '@/shared/utils/currency'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.clearAllMocks())

const ROWS = [
  // GHS 50.00 refundable, GHS 30.00 held back for a claim the insurer has not paid.
  {
    patientId: 'p-1',
    name: 'Ama Mensah',
    patientCode: 'P-001',
    depositBalance: 5000,
    heldBack: 3000,
  },
  {
    patientId: 'p-2',
    name: 'Kofi Owusu',
    patientCode: 'P-002',
    depositBalance: 12000,
    heldBack: 0,
  },
  // An answer from a server that does not send `heldBack` yet.
  { patientId: 'p-3', name: 'Esi Boateng', patientCode: null, depositBalance: 7000 },
]

const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement

describe('the Deposit refunds list', () => {
  it('shows the refundable figure and a muted note with what is held back', async () => {
    vi.mocked(getPatientsWithCredit).mockResolvedValue({
      success: true,
      data: ROWS,
      error: undefined,
    })
    renderWithRouter(<RefundsPage />)

    await screen.findByText('Ama Mensah')
    const row = rowOf('Ama Mensah')
    expect(within(row).getByText(formatCurrency(5000))).toBeInTheDocument()
    const note = within(row).getByText(/held back/i)
    expect(note).toHaveTextContent(
      `${formatCurrency(3000)} held back: an insurance claim the insurer has not paid yet`
    )
    expect(note).toHaveClass('text-muted-foreground')
    // Still offers the refund: GHS 50.00 can go back now.
    expect(within(row).getByRole('button', { name: 'Refund' })).toBeEnabled()
  })

  it('a patient with no claim shows nothing new', async () => {
    vi.mocked(getPatientsWithCredit).mockResolvedValue({
      success: true,
      data: ROWS,
      error: undefined,
    })
    renderWithRouter(<RefundsPage />)

    await screen.findByText('Kofi Owusu')
    for (const name of ['Kofi Owusu', 'Esi Boateng']) {
      const row = rowOf(name)
      expect(within(row).queryByText(/held back/i), name).not.toBeInTheDocument()
    }
    expect(within(rowOf('Kofi Owusu')).getByText(formatCurrency(12000))).toBeInTheDocument()
    expect(within(rowOf('Esi Boateng')).getByText(formatCurrency(7000))).toBeInTheDocument()
    // The note is on the one row that has something held back, and on no other.
    expect(screen.getAllByText(/held back/i)).toHaveLength(1)
  })

  it('says what the figure is: the column is the refundable credit, and the sentence above it is true of it', async () => {
    vi.mocked(getPatientsWithCredit).mockResolvedValue({
      success: true,
      data: ROWS,
      error: undefined,
    })
    renderWithRouter(<RefundsPage />)

    await screen.findByText('Ama Mensah')
    // The figure is the part of the wallet that can be refunded, not the wallet ("Credit balance").
    expect(screen.getByRole('columnheader', { name: 'Refundable credit' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Credit balance' })).not.toBeInTheDocument()
    expect(screen.getByText(/Patients with credit that can be refunded\./)).toBeInTheDocument()
    expect(screen.queryByText(/Patients whose wallet holds credit/)).not.toBeInTheDocument()
  })
})
