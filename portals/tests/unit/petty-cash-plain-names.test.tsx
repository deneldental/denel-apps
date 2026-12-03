/**
 * Task 8.22-D, D-3 (P2-214) — Petty Cash shows a category by its name, not its stored slug.
 *
 * The Settings tab named each switch "Petty cash for lab_work" (the category's stored name in the switch's
 * accessible name, and as the row's title when it has no display name), and the Transactions tab fell back to
 * the stored name for a category with no display name. A category is its display name ("Lab Work"); one with
 * no display name is written in plain words ("Bank fees"), never as the slug.
 *
 * The tabs are real; the server is stubbed.
 */
import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/actions/petty-cash', () => ({
  confirmPettyTransaction: vi.fn(),
  flagPettyTransaction: vi.fn(),
  getPettyBalance: vi.fn(),
  getPettyTransactions: vi.fn(),
  recordPettyReplenishment: vi.fn(),
  setCategoryPetty: vi.fn(),
}))
vi.mock('@/lib/actions/upload', () => ({ uploadExpenseFile: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
// The policy form of Settings -> Petty Cash is not what is read here: only the category list under it.
vi.mock('@/shared/hooks/use-kv-setting', () => ({
  useKvSetting: () => ({
    value: {
      defaultFloat: 5000,
      replenishWarningThreshold: 500,
      singleApprovalLimit: 200,
      maxActiveIousPerStaff: 1,
    },
    setValue: vi.fn(),
    loading: false,
    loadError: null,
    canSave: false,
    saving: false,
    save: vi.fn(),
    refetch: vi.fn(),
  }),
}))

import { PettySettingsTab } from '@/features/petty-cash/components/petty-settings-tab'
import { PettyTransactionsTab } from '@/features/petty-cash/components/petty-transactions-tab'
import { PettyCashPolicySection } from '@/features/settings/components/petty-cash-policy-section'
import { getPettyBalance, getPettyTransactions } from '@/lib/actions/petty-cash'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (path: string) =>
    path === '/api/lookups/expense-categories'
      ? {
          success: true,
          data: [
            {
              id: 'c1',
              name: 'lab_work',
              displayName: 'Lab Work',
              isActive: true,
              isPettyCash: true,
              pettyRefType: 'none',
            },
            {
              id: 'c2',
              name: 'bank_fees',
              displayName: null,
              isActive: true,
              isPettyCash: false,
              pettyRefType: 'none',
            },
          ],
        }
      : { success: true, data: [] }) as never)
})
afterEach(() => vi.resetAllMocks())

describe('Petty Cash -> Settings', () => {
  it('names each switch by the category’s display name: "Petty cash for Lab Work"', async () => {
    renderWithRouter(<PettySettingsTab />)

    expect(
      await screen.findByRole('switch', { name: 'Petty cash for Lab Work' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: /lab_work/i })).not.toBeInTheDocument()
  })

  it('writes a category with no display name in plain words, in the title and in the switch’s name', async () => {
    renderWithRouter(<PettySettingsTab />)

    expect(
      await screen.findByRole('switch', { name: 'Petty cash for Bank fees' })
    ).toBeInTheDocument()
    expect(screen.getByText('Bank fees')).toBeInTheDocument()
    expect(screen.queryByText('bank_fees')).not.toBeInTheDocument()
  })

  it('shows no stored slug on the tab', async () => {
    renderWithRouter(<PettySettingsTab />)
    await screen.findByText('Bank fees')

    expect(document.body.textContent).not.toMatch(/lab_work|bank_fees/i)
  })
})

describe('Settings -> Petty Cash -> Category Enrollment (the same enrolment list, on the Settings page)', () => {
  it('names each switch by the category’s display name, and a category with none in plain words', async () => {
    renderWithRouter(<PettyCashPolicySection />)

    expect(
      await screen.findByRole('switch', { name: 'Petty cash for Lab Work' })
    ).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Petty cash for Bank fees' })).toBeInTheDocument()
    expect(screen.getByText('Bank fees')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: /lab_work|bank_fees/i })).not.toBeInTheDocument()
    expect(screen.queryByText('bank_fees')).not.toBeInTheDocument()
  })
})

describe('Petty Cash -> Transactions', () => {
  const transaction = (id: string, category: string, categoryDisplay: string | null) => ({
    id,
    date: '2026-11-02T10:00:00.000Z',
    category,
    categoryDisplay,
    pettyRefType: null,
    amount: 500,
    paidTo: `Paid ${id}`,
    pettyRefName: null,
    pettyRefContact: null,
    attachmentUrl: null,
    paymentMethod: 'cash',
    description: null,
    confirmationStatus: 'pending',
    confirmationNote: null,
    confirmationProofUrl: null,
    confirmedAt: null,
    submittedBy: 'Sarah',
    confirmedBy: null,
  })

  beforeEach(() => {
    vi.mocked(getPettyBalance).mockResolvedValue({ success: true, data: null } as never)
    vi.mocked(getPettyTransactions).mockResolvedValue({
      success: true,
      data: {
        transactions: [
          transaction('t1', 'lab_work', 'Lab Work'),
          transaction('t2', 'bank_fees', null),
        ],
        totals: { count: 2, amount: 1000, byStatus: { pending: 2 } },
      },
    } as never)
  })

  it('shows the category’s display name, and a category with none in plain words', async () => {
    renderWithRouter(<PettyTransactionsTab />)

    const lab = within((await screen.findByText('Paid t1')).closest('tr') as HTMLElement)
    expect(lab.getByText('Lab Work')).toBeInTheDocument()
    const fees = within(screen.getByText('Paid t2').closest('tr') as HTMLElement)
    expect(fees.getByText('Bank fees')).toBeInTheDocument()
  })

  it('shows no stored slug in the list', async () => {
    renderWithRouter(<PettyTransactionsTab />)
    await waitFor(() => expect(screen.getByText('Paid t2')).toBeInTheDocument())

    expect(document.body.textContent).not.toMatch(/lab_work|bank_fees/i)
  })
})
