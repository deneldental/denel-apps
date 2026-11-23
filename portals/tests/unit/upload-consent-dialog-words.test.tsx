/**
 * Task 8.16 (P2-39) — the upload dialog no longer sends anyone to a template.
 *
 * It said "Upload the 2-page signed consent form (pages 1 and 5) ... The system will automatically combine
 * it with the template pages" and "Upload a 2-page PDF containing the signed pages 1 and 5 from the
 * template": the page numbers and the template were the old Framada form's, which has left the app. What
 * is true without it: the signed form is scanned and uploaded as a PDF (the server still takes exactly two
 * pages, so the dialog says that, and says nothing about whose pages they are).
 */
import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/ortho-consent', () => ({ uploadConsentForm: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ api: { post: vi.fn() } }))
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}))

import { UploadConsentDialog } from '@/features/ortho-consent/components/upload-consent-dialog'

afterEach(() => vi.resetAllMocks())

const PATIENT = { id: 'row-1', name: 'Ama Mensah', patientId: 'DD-0001' }

function openDialog() {
  renderWithRouter(<UploadConsentDialog open onOpenChange={() => {}} patient={PATIENT} />)
  return screen.getByRole('dialog')
}

describe('the Upload Consent Form dialog', () => {
  it('says to upload the signed form for this patient, with their name and ID', () => {
    const dialog = openDialog()

    expect(dialog).toHaveTextContent('Upload the signed consent form for Ama Mensah (DD-0001)')
  })

  it('names no template and no page numbers of a form that is not here', () => {
    const text = openDialog().textContent ?? ''

    expect(text).not.toMatch(/template/i)
    expect(text).not.toMatch(/pages? 1\b|\b1 and 5\b|page 5/i)
    expect(text).not.toMatch(/combine/i)
  })

  it('still says what the server takes: a PDF of two pages, so a scan of another length is no surprise', () => {
    const dialog = openDialog()

    expect(dialog).toHaveTextContent(/PDF.*2 pages/)
    expect(screen.getByLabelText(/Signed consent form/)).toBeInTheDocument()
  })

  it('keeps its Upload button, which waits for a file', () => {
    openDialog()

    expect(screen.getByRole('button', { name: /upload/i })).toBeDisabled()
  })
})
