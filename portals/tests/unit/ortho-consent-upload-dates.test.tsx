/**
 * Task 8.22-F-7 (P2-233) — Ortho Consent shows an upload date only for a form that was uploaded.
 *
 * The list's "Uploaded At" showed a date (23 Nov 2026) for a patient whose status was Unsigned, and the patient's
 * page said "Uploaded on <date>" above the heading "No Consent Form Uploaded": the date looked like an upload that
 * had not happened. A form is uploaded when the row is Signed and holds the address of its scan
 * (`consentFormUrl`); otherwise the list's cell is a dash and the page draws no "Uploaded on" line. (A Signed row
 * with an empty link is one an older upload left behind: the page already says it has no form.)
 */
import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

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
vi.mock('@/shared/hooks/use-stable-file-url', () => ({
  useStableFileUrl: (url: string | null) => url,
}))

import { ConsentFormViewer } from '@/features/ortho-consent/pages/consent-form-viewer'
import { OrthoConsentContent } from '@/features/ortho-consent/pages/ortho-consent-content'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

// Midday UTC: the same calendar day in every zone a clinic could be read from.
const UPLOADED = new Date('2026-11-23T12:00:00.000Z')

const form = (over: Record<string, unknown> = {}) => ({
  id: 'row-1',
  patientId: 'DD-0001',
  name: 'Henry Agbogba',
  phone: null,
  email: null,
  profileImage: null,
  consentFormId: null,
  consentFormUrl: null,
  status: 'unsigned',
  uploadedAt: UPLOADED,
  notes: null,
  createdAt: new Date('2026-10-20T09:00:00Z'),
  ...over,
})

/** A form that really was uploaded: Signed, with the address of its scan. */
const SIGNED = {
  name: 'Ama Signed',
  status: 'signed',
  consentFormId: 'file-1',
  consentFormUrl: 'private-file://consents/ama.pdf',
}

describe('the list’s Uploaded At column', () => {
  /** The text of the "Uploaded At" cell in the row of a patient. */
  function uploadedAtOf(name: string) {
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent)
    const at = headers.indexOf('Uploaded At')
    expect(at, `columns: ${headers.join(' | ')}`).toBeGreaterThanOrEqual(0)
    const row = screen.getByText(name).closest('tr') as HTMLElement
    return within(row).getAllByRole('cell')[at].textContent
  }

  const show = (rows: Array<ReturnType<typeof form>>) =>
    renderWithRouter(<OrthoConsentContent consentForms={rows} onReload={() => {}} />, {
      initialRoute: '/consents/ortho',
    })

  it('an Unsigned patient shows a dash, however the row came by its date', () => {
    show([form()])

    expect(uploadedAtOf('Henry Agbogba')).toBe('—')
    expect(document.body).not.toHaveTextContent('Nov 23, 2026')
  })

  it('a Signed patient with a stored scan shows the date it was uploaded', () => {
    show([form(SIGNED)])

    expect(uploadedAtOf('Ama Signed')).toBe('Nov 23, 2026')
  })

  it('a Signed row with no link (an older upload that stored none) shows a dash', () => {
    show([form({ ...SIGNED, name: 'Old Row', consentFormUrl: '' })])

    expect(uploadedAtOf('Old Row')).toBe('—')
  })

  it('a Signed row whose link is only spaces shows a dash, and so does a missing link', () => {
    show([
      form({ ...SIGNED, name: 'Blank Link', consentFormUrl: '   ' }),
      form({ ...SIGNED, id: 'row-3', name: 'No Link', consentFormUrl: null }),
    ])

    expect(uploadedAtOf('Blank Link')).toBe('—')
    expect(uploadedAtOf('No Link')).toBe('—')
  })

  it('an Unsigned row that still holds a link shows a dash: only a Signed form was uploaded', () => {
    show([form({ consentFormUrl: 'private-file://consents/old.pdf' })])

    expect(uploadedAtOf('Henry Agbogba')).toBe('—')
  })

  it('a patient who never had a row date still shows a dash, as before', () => {
    show([form({ uploadedAt: null })])

    expect(uploadedAtOf('Henry Agbogba')).toBe('—')
  })

  it('each row follows its own form, side by side', () => {
    show([
      form(),
      form({ ...SIGNED, id: 'row-2' }),
      form({ ...SIGNED, id: 'row-3', name: 'Old Row', consentFormUrl: '' }),
    ])

    expect(uploadedAtOf('Henry Agbogba')).toBe('—')
    expect(uploadedAtOf('Ama Signed')).toBe('Nov 23, 2026')
    expect(uploadedAtOf('Old Row')).toBe('—')
  })
})

describe('the patient’s page', () => {
  const open = (over: Record<string, unknown> = {}) =>
    renderWithRouter(<ConsentFormViewer consentForm={form(over)} onReload={() => {}} />, {
      initialRoute: '/consents/ortho/row-1',
    })

  it('an Unsigned patient has no "Uploaded on" line above "No Consent Form Uploaded"', () => {
    open()

    expect(screen.getByText('No Consent Form Uploaded')).toBeInTheDocument()
    expect(screen.queryByText(/Uploaded on/)).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('November 23, 2026')
  })

  it('a Signed patient with a stored scan says when it was uploaded', () => {
    open(SIGNED)

    expect(screen.getByText(/^Uploaded on November 23, 2026 at \d{2}:\d{2}$/)).toBeInTheDocument()
    expect(screen.queryByText('No Consent Form Uploaded')).not.toBeInTheDocument()
  })

  it('an Unsigned row that still holds a link draws no date either', () => {
    open({ consentFormUrl: 'private-file://consents/old.pdf' })

    expect(screen.queryByText(/Uploaded on/)).not.toBeInTheDocument()
  })

  it('a Signed row with no link says no scan is stored, and draws no date', () => {
    open({ ...SIGNED, consentFormUrl: '' })

    // The owner's decision of 2026-12-03 (P2-287): not "No Consent Form Uploaded" beside the word Signed; the words
    // are pinned in ortho-consent-signed-without-scan.test.tsx.
    expect(screen.getByText('No scan is stored')).toBeInTheDocument()
    expect(screen.queryByText(/Uploaded on/)).not.toBeInTheDocument()
  })
})
