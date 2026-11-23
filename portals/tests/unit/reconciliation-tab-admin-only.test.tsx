/**
 * Task 8.18 (P2-81b) — only an administrator records what the insurer paid.
 *
 * `PATCH /api/insurance/reconciliation/:id` with an `insurerPaidAmount` is Administrator-only on the server
 * (403 `ADMINISTRATOR_ONLY`): it posts the insurer's payment and releases the claim's wallet credit for a
 * refund. A control the server would refuse is not offered, so the Reconciliation tab draws its "Reconcile"
 * button (which opens the "Mark Reconciled" sheet) for an administrator only; anyone else who sees a pending
 * entry reads a short sentence in its place. Raising an entry ("New Entry") is unchanged.
 *
 * The tab is real; the network and the permissions are stubbed.
 */
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }))
const perms = vi.hoisted(() => ({ value: { isAdmin: false } as { isAdmin: boolean } | null }))
vi.mock('@/lib/permissions-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions-context')>()),
  usePermissions: () => perms.value,
  useCan: () => true,
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { ReconciliationTab } from '@/features/insurance/components/reconciliation-tab'
import { api } from '@/lib/api-client'
import { renderWithRouter, settled } from './_test-utils'

const entry = (over: Record<string, unknown>) => ({
  id: 'e-1',
  companyId: 'c-1',
  patientId: 'p-1',
  cardNumber: 'CARD-1',
  treatmentSourceType: 'invoice',
  treatmentSourceId: 't-1',
  chargedAmount: 50000,
  insurerPaidAmount: null,
  reconciledAt: null,
  notes: null,
  walletTransactionId: 'wt-1',
  recordedById: 'u-1',
  recordedAt: '2026-11-10T10:00:00.000Z',
  updatedAt: '2026-11-10T10:00:00.000Z',
  patient: { id: 'p-1', name: 'Ama Mensah', patientId: 'P-1' },
  company: { id: 'c-1', name: 'Acme Health' },
  ...over,
})

const PENDING = entry({})
const OTHER_PENDING = entry({
  id: 'e-3',
  cardNumber: 'CARD-3',
  patient: { id: 'p-3', name: 'Esi Boateng', patientId: 'P-3' },
})
const DONE = entry({
  id: 'e-2',
  cardNumber: 'CARD-2',
  insurerPaidAmount: 50000,
  reconciledAt: '2026-11-11T10:00:00.000Z',
  patient: { id: 'p-2', name: 'Kofi Owusu', patientId: 'P-2' },
})

const SENTENCE = /Only an administrator records the insurer.s payment\./

beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue({ success: true, data: [PENDING, DONE, OTHER_PENDING] })
})
afterEach(() => {
  vi.clearAllMocks()
  perms.value = { isAdmin: false }
})

async function mount() {
  const { queryClient } = renderWithRouter(<ReconciliationTab companies={[]} />)
  await screen.findByText('Ama Mensah')
  await settled(queryClient)
}

const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement

describe('the Reconciliation tab', () => {
  it('does not offer Reconcile to a receptionist: each pending entry says who records the payment instead', async () => {
    perms.value = { isAdmin: false }
    await mount()

    expect(screen.queryByRole('button', { name: /reconcile/i })).not.toBeInTheDocument()
    expect(within(rowOf('Ama Mensah')).getByText(SENTENCE)).toBeInTheDocument()
    expect(within(rowOf('Esi Boateng')).getByText(SENTENCE)).toBeInTheDocument()
    // An entry that is settled already has nothing to record, so it says nothing.
    expect(within(rowOf('Kofi Owusu')).queryByText(SENTENCE)).not.toBeInTheDocument()
    expect(screen.getAllByText(SENTENCE)).toHaveLength(2)
  })

  it('a receptionist still raises entries: New Entry is there', async () => {
    perms.value = { isAdmin: false }
    await mount()

    expect(screen.getByRole('button', { name: /new entry/i })).toBeInTheDocument()
  })

  it('offers Reconcile to an administrator on each pending entry, and no sentence', async () => {
    perms.value = { isAdmin: true }
    await mount()

    expect(
      within(rowOf('Ama Mensah')).getByRole('button', { name: /reconcile/i })
    ).toBeInTheDocument()
    expect(
      within(rowOf('Esi Boateng')).getByRole('button', { name: /reconcile/i })
    ).toBeInTheDocument()
    // The settled entry has no button, as before.
    expect(within(rowOf('Kofi Owusu')).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByText(SENTENCE)).not.toBeInTheDocument()
  })

  it('Reconcile opens the Mark Reconciled sheet for an administrator', async () => {
    perms.value = { isAdmin: true }
    await mount()

    fireEvent.click(within(rowOf('Ama Mensah')).getByRole('button', { name: /reconcile/i }))

    expect(await screen.findByText('Mark Reconciled')).toBeInTheDocument()
  })

  it('fails closed while the permissions are not known yet: no button, the sentence', async () => {
    perms.value = null
    await mount()

    expect(screen.queryByRole('button', { name: /reconcile/i })).not.toBeInTheDocument()
    expect(screen.getAllByText(SENTENCE)).toHaveLength(2)
  })
})
