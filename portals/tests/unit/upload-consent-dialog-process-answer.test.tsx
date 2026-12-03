/**
 * Task 8.22-A (P2-199) — the signed scan is linked to the patient, or the upload says it failed.
 *
 * Uploading a consent form is two requests: `POST /api/ortho-consent/process` checks the scan (a PDF of two
 * pages) and stores it, and answers `{ success: true, url }` with the stored file's address at the TOP LEVEL
 * of its body; `POST /api/ortho-consent` then records the patient's row as Signed, with that address. The
 * dialog read the address from `data.url`, which the server never sends, so every upload saved a Signed
 * row with `consentFormUrl: ""`: the list said Signed, the patient's page said "No Consent Form Uploaded",
 * and nothing in the app could open the scan.
 *
 * The dialog and the actions are real; only the network client is stubbed, so both requests are seen.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { post: vi.fn() } }))
vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    loading: vi.fn(() => 'toast-id'),
    dismiss: vi.fn(),
  },
}))

import { UploadConsentDialog } from '@/features/ortho-consent/components/upload-consent-dialog'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

afterEach(() => vi.resetAllMocks())

const PATIENT = { id: 'row-1', name: 'Ama Mensah', patientId: 'DD-0001' }
const PROCESS = '/api/ortho-consent/process'
const SAVE = '/api/ortho-consent'
const URL_OF_SCAN = 'https://files.example/consent.pdf'
const NOT_STORED = 'The scan could not be stored. Try again.'

/** What each of the two requests answers; the save succeeds unless a test says otherwise. */
function serverAnswers(process: unknown, save: unknown = { success: true }) {
  vi.mocked(api.post).mockImplementation((async (path: string) =>
    path === PROCESS ? process : save) as never)
}

/** Open the dialog, pick a scan and press Upload. */
async function uploadScan() {
  const user = userEvent.setup()
  const onOpenChange = vi.fn()
  const onSuccess = vi.fn()
  renderWithRouter(
    <UploadConsentDialog open onOpenChange={onOpenChange} patient={PATIENT} onSuccess={onSuccess} />
  )
  const scan = new File(['%PDF-1.4'], 'scan.pdf', { type: 'application/pdf' })
  await user.upload(screen.getByLabelText(/Signed consent form/), scan)
  await user.click(screen.getByRole('button', { name: /^upload$/i }))
  return { onOpenChange, onSuccess }
}

const saveCalls = () => vi.mocked(api.post).mock.calls.filter(([path]) => path === SAVE)

describe('a good upload links the stored scan to the patient (P2-199)', () => {
  it('sends the address the server gave at the top level as the saved consentFormUrl', async () => {
    serverAnswers({ success: true, url: URL_OF_SCAN })

    const { onOpenChange, onSuccess } = await uploadScan()

    await waitFor(() => expect(saveCalls()).toHaveLength(1))
    expect(saveCalls()[0][1]).toEqual({
      patientId: 'row-1',
      consentFormUrl: URL_OF_SCAN,
      notes: undefined,
    })
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Consent form uploaded successfully')
    )
    expect(onSuccess).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('sends the scan and the patient name to the process step, as before', async () => {
    serverAnswers({ success: true, url: URL_OF_SCAN })

    await uploadScan()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2))
    const [path, body] = vi.mocked(api.post).mock.calls[0]
    expect(path).toBe(PROCESS)
    expect(body).toBeInstanceOf(FormData)
    expect((body as FormData).get('patientName')).toBe('Ama Mensah')
    expect(((body as FormData).get('file') as File).name).toBe('scan.pdf')
  })
})

describe('a process step that says success but names no file saves nothing (P2-199)', () => {
  it.each([
    ['no address at all', { success: true }],
    ['an empty address', { success: true, url: '' }],
    ['a blank address', { success: true, url: '   ' }],
    ['an address that is not text', { success: true, url: null }],
  ])('%s: no Signed row is saved, and the person is told the scan was not stored', async (_what, answer) => {
    serverAnswers(answer)

    const { onOpenChange, onSuccess } = await uploadScan()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NOT_STORED))
    // Only the process step was asked: a row with an empty link is never written.
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(saveCalls()).toHaveLength(0)
    expect(toast.success).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })
})

describe('a refused scan is reported as before', () => {
  it('shows the server’s sentence and saves nothing', async () => {
    serverAnswers({
      success: false,
      error: 'Invalid PDF: Expected a scan of 2 pages, but found 1.',
    })

    const { onSuccess } = await uploadScan()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Invalid PDF: Expected a scan of 2 pages, but found 1.'
      )
    )
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('a refused SAVE (after a good process step) keeps the dialog open and says why', async () => {
    serverAnswers({ success: true, url: URL_OF_SCAN }, { success: false, error: 'Invalid patient' })

    const { onSuccess, onOpenChange } = await uploadScan()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Invalid patient'))
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })
})
