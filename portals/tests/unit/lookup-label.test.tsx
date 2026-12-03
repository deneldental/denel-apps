/**
 * Task 8.22-D, D-3 (P2-214) — a payment method and an expense category are shown by the clinic's own display
 * name, never as the stored slug.
 *
 * The Expenses list and the daily report wrote "Lab_work", "mobile_money" and "cash" (the stored words, lower
 * case and underscored). `lookupLabel` reads a stored name against the lookup's display names (the clinic's
 * words: "Mobile Money", "Communications (SMS / Email)") and, when the lookup has no row or no display name
 * for it, writes the name in plain words ("Bank wire"). The two hooks read the lookups the pickers read
 * (`usePaymentMethods` and the expense-category picker share their cache entries with them).
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))

import { api } from '@/lib/api-client'
import { useExpenseCategoryLabel, usePaymentMethodLabel } from '@/shared/hooks/use-lookup-label'
import { lookupLabel } from '@/shared/utils/lookup-label'

afterEach(() => vi.resetAllMocks())

describe('lookupLabel', () => {
  const names = new Map<string, string | null>([
    ['mobile_money', 'Mobile Money'],
    ['cash', 'Cash'],
    ['card', null],
    ['momo', '   '],
  ])

  it('is the display name the lookup gives the stored name', () => {
    expect(lookupLabel('mobile_money', names)).toBe('Mobile Money')
    expect(lookupLabel('cash', names)).toBe('Cash')
  })

  it('finds the row whatever the capitals or the spaces around the stored name', () => {
    expect(lookupLabel('Mobile_Money', names)).toBe('Mobile Money')
    expect(lookupLabel('  CASH ', names)).toBe('Cash')
  })

  it('writes a name the lookup has no row for in plain words', () => {
    expect(lookupLabel('bank_wire', names)).toBe('Bank wire')
    expect(lookupLabel('Lab_work', names)).toBe('Lab work')
  })

  it('writes a name whose row has no display name (or a blank one) in plain words', () => {
    expect(lookupLabel('card', names)).toBe('Card')
    expect(lookupLabel('momo', names)).toBe('Momo')
  })

  it('answers an empty text for nothing', () => {
    expect(lookupLabel(null, names)).toBe('')
    expect(lookupLabel(undefined, names)).toBe('')
    expect(lookupLabel('  ', names)).toBe('')
  })

  // A plain object answers `constructor` with a function: a name is looked up as an own key only.
  it('reads constructor as a plain word, not as a property of the map', () => {
    expect(lookupLabel('constructor', names)).toBe('Constructor')
  })
})

describe('the label hooks', () => {
  function wrapper({ children }: { children: ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }

  function theLookupsAnswer() {
    vi.mocked(api.get).mockImplementation((async (path: string) => {
      if (path === '/api/lookups/payment-methods')
        return {
          success: true,
          data: [
            { id: 'm1', name: 'mobile_money', displayName: 'Mobile Money', isActive: true },
            { id: 'm2', name: 'cash', displayName: 'Cash', isActive: true },
          ],
        }
      if (path === '/api/lookups/expense-categories')
        return {
          success: true,
          data: [
            { id: 'c1', name: 'lab_work', displayName: 'Lab Work', isActive: true },
            {
              id: 'c2',
              name: 'communications',
              displayName: 'Communications (SMS / Email)',
              isActive: true,
            },
          ],
        }
      return { success: true, data: [] }
    }) as never)
  }

  it('a payment method is the lookup’s display name, once the lookup is read', async () => {
    theLookupsAnswer()
    const { result } = renderHook(() => usePaymentMethodLabel(), { wrapper })

    await waitFor(() => expect(result.current('mobile_money')).toBe('Mobile Money'))
    expect(result.current('cash')).toBe('Cash')
  })

  it('a payment method the lookup does not hold is written in plain words', async () => {
    theLookupsAnswer()
    const { result } = renderHook(() => usePaymentMethodLabel(), { wrapper })

    await waitFor(() => expect(result.current('mobile_money')).toBe('Mobile Money'))
    expect(result.current('bank_wire')).toBe('Bank wire')
  })

  it('an expense category is the lookup’s display name', async () => {
    theLookupsAnswer()
    const { result } = renderHook(() => useExpenseCategoryLabel(), { wrapper })

    await waitFor(() => expect(result.current('lab_work')).toBe('Lab Work'))
    expect(result.current('communications')).toBe('Communications (SMS / Email)')
    expect(result.current('office_rent')).toBe('Office rent')
  })

  it('reads the same lookups the pickers read', async () => {
    theLookupsAnswer()
    renderHook(() => [usePaymentMethodLabel(), useExpenseCategoryLabel()], { wrapper })

    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/lookups/payment-methods'))
    expect(api.get).toHaveBeenCalledWith('/api/lookups/expense-categories')
  })

  it('asks for no lookup while a screen has nothing to name, and writes plain words', () => {
    const { result } = renderHook(
      () => [
        usePaymentMethodLabel({ enabled: false }),
        useExpenseCategoryLabel({ enabled: false }),
      ],
      { wrapper }
    )

    expect(api.get).not.toHaveBeenCalled()
    expect(result.current[0]('mobile_money')).toBe('Mobile money')
    expect(result.current[1]('lab_work')).toBe('Lab work')
  })

  it('writes plain words while the lookup is on its way or when it could not be read', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: false, error: 'Network down' } as never)
    const { result } = renderHook(() => usePaymentMethodLabel(), { wrapper })

    expect(result.current('mobile_money')).toBe('Mobile money')
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(result.current('mobile_money')).toBe('Mobile money')
  })
})
