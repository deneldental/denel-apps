/**
 * Task 8.22 (the owner's decision of 2026-12-03, P2-287) — a Signed row that holds no scan says so.
 *
 * An older upload (made before the scan's address was stored) left rows that read "Signed" in the list while the
 * patient's page said "No Consent Form Uploaded" and "This patient has not submitted their ortho consent form
 * yet": the two words contradicted each other. A form is Signed with a scan (green "Signed"), Signed with no scan
 * (amber "Signed, no scan": the form was marked signed, but no scan was stored) or Unsigned. The page of the
 * second kind no longer says "No Consent Form Uploaded": it says no scan is stored and offers ONE button, "Upload
 * Consent Form" (there is no scan to replace), or tells a role that cannot upload to ask reception.
 */
import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const perms = vi.hoisted(() => ({ canUpload: true }))

vi.mock('@/lib/actions/ortho-consent', () => ({
  getOrthoConsentForms: vi.fn(),
  deleteConsentForm: vi.fn(),
  uploadConsentForm: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/features/ortho-consent/components/upload-consent-dialog', () => ({
  UploadConsentDialog: () => null,
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: () => perms.canUpload }))
vi.mock('@/shared/hooks/use-stable-file-url', () => ({
  useStableFileUrl: (url: string | null) => url,
}))

import { ConsentFormViewer } from '@/features/ortho-consent/pages/consent-form-viewer'
import { OrthoConsentContent } from '@/features/ortho-consent/pages/ortho-consent-content'
import { renderWithRouter } from './_test-utils'

afterEach(() => {
  vi.resetAllMocks()
  perms.canUpload = true
})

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
  uploadedAt: new Date('2026-11-23T12:00:00.000Z'),
  notes: null,
  createdAt: new Date('2026-10-20T09:00:00Z'),
  ...over,
})

/** Signed, with the address of its scan. */
const WITH_SCAN = {
  name: 'Ama Scanned',
  status: 'signed',
  consentFormId: 'file-1',
  consentFormUrl: 'private-file://consents/ama.pdf',
}
/** Signed, but an older upload stored no scan. */
const NO_SCAN = { name: 'Old Row', status: 'signed', consentFormId: null, consentFormUrl: '' }

describe('the list’s Status column', () => {
  const statusOf = (name: string) => {
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent)
    const at = headers.indexOf('Status')
    expect(at, `columns: ${headers.join(' | ')}`).toBeGreaterThanOrEqual(0)
    const row = screen.getByText(name).closest('tr') as HTMLElement
    return within(row).getAllByRole('cell')[at].textContent
  }

  const show = (rows: Array<ReturnType<typeof form>>) =>
    renderWithRouter(<OrthoConsentContent consentForms={rows} onReload={() => {}} />, {
      initialRoute: '/consents/ortho',
    })

  it('each kind of row says what it is: Signed, Signed with no scan, Unsigned', () => {
    show([
      form(WITH_SCAN),
      form({ ...NO_SCAN, id: 'row-2' }),
      form({ id: 'row-3', name: 'Never Filed' }),
    ])

    expect(statusOf('Ama Scanned')).toBe('Signed')
    expect(statusOf('Old Row')).toBe('Signed, no scan')
    expect(statusOf('Never Filed')).toBe('Unsigned')
  })

  it('a link of only spaces, or no link at all, is a Signed row with no scan', () => {
    show([
      form({ ...NO_SCAN, name: 'Blank Link', consentFormUrl: '   ' }),
      form({ ...NO_SCAN, id: 'row-2', name: 'No Link', consentFormUrl: null }),
    ])

    expect(statusOf('Blank Link')).toBe('Signed, no scan')
    expect(statusOf('No Link')).toBe('Signed, no scan')
  })
})

describe('the patient’s page of a Signed row with no scan', () => {
  const open = (over: Record<string, unknown> = {}) =>
    renderWithRouter(<ConsentFormViewer consentForm={form(over)} onReload={() => {}} />, {
      initialRoute: '/consents/ortho/row-1',
    })

  it('says no scan is stored, never "No Consent Form Uploaded" beside the word Signed', () => {
    open(NO_SCAN)

    expect(screen.getByText('Signed, no scan')).toBeInTheDocument()
    expect(screen.getByText('No scan is stored')).toBeInTheDocument()
    expect(screen.getByText(/marked signed, but no scan was stored for it/)).toBeInTheDocument()
    expect(screen.queryByText('No Consent Form Uploaded')).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('has not submitted')
    expect(screen.queryByText(/Uploaded on/)).not.toBeInTheDocument()
  })

  it('offers one button, Upload Consent Form (there is no scan to replace)', () => {
    open(NO_SCAN)

    expect(screen.getByRole('button', { name: /Upload Consent Form/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Replace Form/ })).not.toBeInTheDocument()
    expect(document.body).toHaveTextContent('Have the signed paper scanned and upload it here.')
  })

  it('a role that cannot upload is told to ask reception, and gets no button', () => {
    perms.canUpload = false
    open(NO_SCAN)

    expect(document.body).toHaveTextContent('Ask reception to upload the scan.')
    expect(screen.queryByRole('button', { name: /Upload Consent Form/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Replace Form/ })).not.toBeInTheDocument()
  })
})

describe('the other two kinds of page read as they did', () => {
  const open = (over: Record<string, unknown> = {}) =>
    renderWithRouter(<ConsentFormViewer consentForm={form(over)} onReload={() => {}} />, {
      initialRoute: '/consents/ortho/row-1',
    })

  it('a Signed row with a scan: Signed, the scan, Replace Form, and no "no scan" wording', () => {
    open(WITH_SCAN)

    expect(screen.getByText('Signed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /View\/Download Consent Form/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Replace Form/ })).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('no scan')
  })

  it('an Unsigned row: Unsigned, "No Consent Form Uploaded" and its own sentence', () => {
    open()

    expect(screen.getByText('Unsigned')).toBeInTheDocument()
    expect(screen.getByText('No Consent Form Uploaded')).toBeInTheDocument()
    expect(document.body).toHaveTextContent(
      'This patient has not submitted their ortho consent form yet.'
    )
    expect(screen.getByRole('button', { name: /Upload Consent Form/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Replace Form/ })).not.toBeInTheDocument()
  })
})
