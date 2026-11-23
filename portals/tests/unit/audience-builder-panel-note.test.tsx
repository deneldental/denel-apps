/**
 * The audience builder says who it left out for lack of a phone number (final review R3a-02).
 *
 * The server (`POST /api/crm/audience`) now carries each patient's contact number — a child's
 * guardian's — and leaves out a patient with nobody to text, counting them in `leftOutNoPhone`. The
 * Bulk SMS tab and the composer count only the people who can be texted, and this panel says how
 * many were left out, instead of counting a patient with a blank number as a text to be sent.
 */
import { screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/crm', () => ({ resolveAudience: vi.fn() }))
vi.mock('@/lib/actions/services', () => ({
  getServices: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/shared/hooks/use-patient-tag-catalog', () => ({
  usePatientTagCatalog: () => ({ catalog: [] }),
}))

import { AudienceBuilderPanel } from '@/features/crm/components/audience-builder-panel'
import { resolveAudience } from '@/lib/actions/crm'
import { renderWithRouter } from './_test-utils'

const AMA = { patientId: 'p1', patientName: 'Ama Mensah', phone: '0240000001' }

beforeEach(() => {
  vi.mocked(resolveAudience).mockResolvedValue({
    success: true,
    data: { recipients: [AMA], count: 1, leftOutNoPhone: 0 },
  } as never)
})
afterEach(() => vi.resetAllMocks())

describe('the audience builder panel', () => {
  it('says how many patients were left out for want of a phone number', async () => {
    vi.mocked(resolveAudience).mockResolvedValue({
      success: true,
      data: { recipients: [AMA], count: 1, leftOutNoPhone: 3 },
    } as never)
    const onResolved = vi.fn()
    renderWithRouter(<AudienceBuilderPanel onResolved={onResolved} />)

    expect(
      await screen.findByText('3 patients have no phone number and are left out.')
    ).toBeInTheDocument()
    expect(onResolved).toHaveBeenLastCalledWith([AMA])
    expect(screen.getByText(/recipient match/)).toBeInTheDocument()
  })

  it('says it in the singular for one', async () => {
    vi.mocked(resolveAudience).mockResolvedValue({
      success: true,
      data: { recipients: [AMA], count: 1, leftOutNoPhone: 1 },
    } as never)
    renderWithRouter(<AudienceBuilderPanel onResolved={() => undefined} />)

    expect(
      await screen.findByText('1 patient has no phone number and is left out.')
    ).toBeInTheDocument()
  })

  it('says nothing when nobody was left out', async () => {
    renderWithRouter(<AudienceBuilderPanel onResolved={() => undefined} />)

    await waitFor(() => expect(screen.getByText(/recipient match/)).toBeInTheDocument())
    expect(screen.queryByText(/no phone number/)).not.toBeInTheDocument()
  })

  it('says nothing when the server does not say (an older answer)', async () => {
    vi.mocked(resolveAudience).mockResolvedValue({
      success: true,
      data: { recipients: [AMA], count: 1 },
    } as never)
    renderWithRouter(<AudienceBuilderPanel onResolved={() => undefined} />)

    await waitFor(() => expect(screen.getByText(/recipient match/)).toBeInTheDocument())
    expect(screen.queryByText(/no phone number/)).not.toBeInTheDocument()
  })
})
