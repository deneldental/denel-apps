/**
 * Task 8.1 — the two calls the day's list gained: Create invoice, and what was paid for a visit.
 *
 * `pnpm audit:contracts` proves each path matches a route the backend registers; these pin what the
 * screens rely on beyond that: the body goes through untouched (the server prices it, so the action
 * adds nothing of its own), the answer comes back as the server gave it (a refusal's `code` is how
 * the sheet tells "the list is out of date" from a mistake), and the paid-total read is addressed to the
 * visit it is asked about.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn() } }))

import { createVisitInvoice, getVisitPaidTotal } from '@/lib/actions/worklist'
import { api } from '@/lib/api-client'

afterEach(() => vi.resetAllMocks())

describe('createVisitInvoice', () => {
  it('posts the body, untouched, to the invoice route of that visit', async () => {
    vi.mocked(api.post).mockResolvedValue({ success: true } as never)
    const body = {
      lines: [{ serviceId: 'svc-1', quantity: 2, surcharge: null, discount: null }],
      sources: [{ method: 'cash', amount: 5000 }],
      description: 'Scaling',
      sendSms: true,
    }

    await createVisitInvoice('visit-1', body)

    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith('/api/worklist/visit-1/invoice', body)
  })

  it('hands back what the server answered, so a 409’s code reaches the sheet', async () => {
    const answer = {
      error: 'This visit already has invoice INV-1.',
      code: 'VISIT_ALREADY_INVOICED',
    }
    vi.mocked(api.post).mockResolvedValue(answer as never)

    const res = await createVisitInvoice('visit-1', { lines: [] })

    expect(res).toBe(answer)
  })
})

describe('getVisitPaidTotal', () => {
  it('reads what was received for that visit from the appointment-workflow route', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: true, data: { paidTotal: 10000 } } as never)

    const res = await getVisitPaidTotal('visit-9')

    expect(api.get).toHaveBeenCalledWith('/api/appointment-workflow/visit-9/paid-total')
    expect(res.data?.paidTotal).toBe(10000)
  })

  it('hands back a refusal as it came (403 for someone who may not read payments)', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: false, error: 'Unauthorized' } as never)

    const res = await getVisitPaidTotal('visit-9')

    expect(res).toEqual({ success: false, error: 'Unauthorized' })
  })
})
