/**
 * Task 8.22 (found by the review of chapter 2, part C) — the Ortho Consent list's "All Status" box.
 *
 * Choosing Unsigned kept the Signed rows as well: the column's filter asked `value.includes(status)`, a substring
 * test, and the word "unsigned" contains the word "signed". The filter now compares the two words whole: Signed
 * keeps Signed rows (a row with no stored scan included: its status is still signed), Unsigned keeps Unsigned rows
 * only, All Status keeps every row.
 */
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/ortho-consent', () => ({
  getOrthoConsentForms: vi.fn(),
  deleteConsentForm: vi.fn(),
  uploadConsentForm: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/features/ortho-consent/components/upload-consent-dialog', () => ({
  UploadConsentDialog: () => null,
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: () => true }))

import { OrthoConsentContent } from '@/features/ortho-consent/pages/ortho-consent-content'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

const row = (id: string, name: string, over: Record<string, unknown>) => ({
  id,
  patientId: `DD-${id}`,
  name,
  phone: null,
  email: null,
  profileImage: null,
  consentFormId: null,
  consentFormUrl: null,
  status: 'unsigned',
  uploadedAt: null,
  notes: null,
  createdAt: new Date('2026-10-20T09:00:00Z'),
  ...over,
})

const ROWS = [
  row('1', 'Ama Scanned', {
    status: 'signed',
    consentFormId: 'f1',
    consentFormUrl: 'private-file://consents/a.pdf',
  }),
  row('2', 'Old Row', { status: 'signed', consentFormUrl: '' }),
  row('3', 'Never Filed', {}),
]

function show() {
  renderWithRouter(<OrthoConsentContent consentForms={ROWS} onReload={() => {}} />, {
    initialRoute: '/consents/ortho',
  })
}

async function choose(option: string) {
  fireEvent.click(screen.getByRole('combobox'))
  fireEvent.click(await screen.findByRole('option', { name: option }))
}

const names = () =>
  ['Ama Scanned', 'Old Row', 'Never Filed'].filter((n) => screen.queryByText(n) !== null)

describe('the "All Status" box narrows the list by the whole word', () => {
  it('All Status shows every row', () => {
    show()

    expect(names()).toEqual(['Ama Scanned', 'Old Row', 'Never Filed'])
  })

  it('Signed keeps the Signed rows, the one with no scan included, and leaves the Unsigned one out', async () => {
    show()

    await choose('Signed')

    expect(names()).toEqual(['Ama Scanned', 'Old Row'])
  })

  it('Unsigned keeps the Unsigned row only: "unsigned" contains "signed", but a Signed row is not Unsigned', async () => {
    show()

    await choose('Unsigned')

    expect(names()).toEqual(['Never Filed'])
  })

  it('going back to All Status brings every row back', async () => {
    show()
    await choose('Unsigned')

    await choose('All Status')

    expect(names()).toEqual(['Ama Scanned', 'Old Row', 'Never Filed'])
  })
})
