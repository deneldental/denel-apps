/**
 * `POST /api/ortho-consent/process` — a scanned consent form must never replace another. See
 * project-docs/DENEL_FRAMADA_AUDIT_2026-10-25.md (§8.14).
 *
 * The processed PDF was stored as `consent-forms/<patient name>_<ddMMMyyyy>.pdf`. Two patients with
 * the same name processed on the same day (a common name on a busy day), or the same patient twice,
 * wrote to the same key, and a plain PutObject overwrites: the earlier patient's signed consent
 * form was replaced by the later one's, and the first patient's record then pointed at someone
 * else's document. The key now ends in random bits, like every other object the backend names.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => ({})) }))
vi.mock('../../src/lib/audit', () => ({ createAuditLog: vi.fn() }))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/pdf-utils', () => ({
  validateConsentFormUpload: vi.fn(async () => ({ valid: true })),
  processUploadedConsentForm: vi.fn(async () => new Uint8Array([37, 80, 68, 70])),
}))
vi.mock('../../src/lib/storage-router', () => ({
  uploadToCategory: vi.fn(async (_category: string, key: string) => ({
    url: `private-file://r2/${key}#t`,
  })),
}))

import { logError } from '../../src/lib/logger'
import { processUploadedConsentForm, validateConsentFormUpload } from '../../src/lib/pdf-utils'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { uploadToCategory } from '../../src/lib/storage-router'
import { orthoConsentApp } from '../../src/routes/ortho-consent'

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockCheckPermission = vi.mocked(checkPermission)
const mockUpload = vi.mocked(uploadToCategory)
const mockValidate = vi.mocked(validateConsentFormUpload)
const mockWrap = vi.mocked(processUploadedConsentForm)

const app = new Hono<HonoEnv>()
app.route('/api/ortho-consent', orthoConsentApp)

function processForm(patientName: string, type = 'application/pdf') {
  const form = new FormData()
  form.append('file', new File([new Uint8Array([37, 80, 68, 70])], 'scan.pdf', { type }))
  form.append('patientName', patientName)
  return app.request('/api/ortho-consent/process', { method: 'POST', body: form })
}

/** A posted scan with bytes of its own, so what is stored can be compared with what was sent. */
function processScan(bytes: number[], patientName = 'Ama Mensah') {
  const form = new FormData()
  form.append('file', new File([new Uint8Array(bytes)], 'scan.pdf', { type: 'application/pdf' }))
  form.append('patientName', patientName)
  return app.request('/api/ortho-consent/process', { method: 'POST', body: form })
}

/** Post any file as the scan, whatever its bytes, name and declared type say. */
function processFile(file: File, patientName = 'Ama Mensah') {
  const form = new FormData()
  form.append('file', file)
  form.append('patientName', patientName)
  return app.request('/api/ortho-consent/process', { method: 'POST', body: form })
}

beforeEach(() => {
  vi.stubEnv('PDF_TEMPLATE_BASE_URL', 'https://templates.example.test')
  mockGetCurrentUser.mockResolvedValue({
    id: 'u-1',
    email: 'staff@deneldental.com',
    name: 'Staff',
    role: 'user',
    roleId: 'receptionist',
  })
  mockCheckPermission.mockResolvedValue(true)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('POST /api/ortho-consent/process — the stored name', () => {
  it('gives two forms for the same name on the same day two different objects', async () => {
    const first = await processForm('Ama Mensah')
    const second = await processForm('Ama Mensah')
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)

    const [one, two] = mockUpload.mock.calls.map((call) => call[1])
    expect(one).not.toBe(two)
    expect(mockUpload.mock.calls.every((call) => call[0] === 'patient_records')).toBe(true)
  })

  it('keeps the readable part, then random bits, then the extension', async () => {
    await processForm('Ama Mensah')
    const key = mockUpload.mock.calls[0][1]
    expect(key).toMatch(/^consent-forms\/ama_mensah_\d{2}[a-z]{3}\d{4}-[0-9a-f]{16}\.pdf$/)
  })

  it('turns a name that tries to be a path into a harmless label', async () => {
    await processForm('../../etc/passwd')
    const key = mockUpload.mock.calls[0][1]
    expect(key).toMatch(/^consent-forms\/[a-z0-9_]+_\d{2}[a-z]{3}\d{4}-[0-9a-f]{16}\.pdf$/)
    expect(key).not.toContain('..')
    expect(key.split('/')).toHaveLength(2)
  })

  it('answers with the stored address', async () => {
    const res = await processForm('Ama Mensah')
    const body = (await res.json()) as { success: boolean; url: string }
    expect(body.success).toBe(true)
    expect(body.url).toBe(`private-file://r2/${mockUpload.mock.calls[0][1]}#t`)
  })
})

describe('POST /api/ortho-consent/process — what it still refuses', () => {
  it('refuses a caller without ortho_consent:create, and stores nothing', async () => {
    mockCheckPermission.mockResolvedValue(false)
    expect((await processForm('Ama Mensah')).status).toBe(403)
    expect(mockUpload).not.toHaveBeenCalled()
  })

  it('refuses a file that is not a PDF, and stores nothing', async () => {
    expect((await processForm('Ama Mensah', 'image/png')).status).toBe(400)
    expect(mockUpload).not.toHaveBeenCalled()
  })

  it('refuses a request with no patient name', async () => {
    const form = new FormData()
    form.append(
      'file',
      new File([new Uint8Array([37, 80, 68, 70])], 'scan.pdf', { type: 'application/pdf' })
    )
    const res = await app.request('/api/ortho-consent/process', { method: 'POST', body: form })
    expect(res.status).toBe(400)
    expect(mockUpload).not.toHaveBeenCalled()
  })
})

/**
 * Task 8.16 (P2-39, owner answer 8) — the Framada form left the app, and the upload stays.
 *
 * The route used to build every stored form as the clinic's cover + the scan's page 1 + template pages 2-4
 * + the scan's page 2, fetching the four template pages from `PDF_TEMPLATE_BASE_URL`, and answered 500
 * "PDF_TEMPLATE_BASE_URL not configured" when it was not set (it is in no Doppler config here). So the
 * upload could not work at all, and wherever it was set it wrapped a Denel patient's signature in the old
 * Framada cover. Now the wrapped form is for an operator who configured one: with the variable unset or
 * blank the scan, validated exactly as before (two pages), is stored AS IT IS: no cover, no template page,
 * nothing fetched.
 */
describe('POST /api/ortho-consent/process — with no template address', () => {
  const SCAN = [37, 80, 68, 70, 45, 49, 46, 55, 10, 1, 2, 3]
  const stored = () => Array.from(mockUpload.mock.calls[0][2] as Buffer)

  /** The two places a wrapped form could come from: the composition and the network. */
  const fetchSpy = vi.fn()
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchSpy)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('stores the scan as it is, with no cover and no template page, and fetches nothing', async () => {
    vi.stubEnv('PDF_TEMPLATE_BASE_URL', undefined)

    const res = await processScan(SCAN)

    expect(res.status).toBe(200)
    expect(stored()).toEqual(SCAN)
    expect(mockWrap).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('no longer answers 500 "PDF_TEMPLATE_BASE_URL not configured"', async () => {
    vi.stubEnv('PDF_TEMPLATE_BASE_URL', undefined)

    const res = await processScan(SCAN)

    expect(res.status).not.toBe(500)
    expect(JSON.stringify(await res.json())).not.toMatch(/PDF_TEMPLATE_BASE_URL/)
  })

  it('treats a blank address as none', async () => {
    for (const blank of ['', '   ']) {
      vi.stubEnv('PDF_TEMPLATE_BASE_URL', blank)
      mockUpload.mockClear()

      const res = await processScan(SCAN)

      expect(res.status, JSON.stringify(blank)).toBe(200)
      expect(stored()).toEqual(SCAN)
    }
    expect(mockWrap).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('still checks the scan first: a scan of the wrong length is refused with the sentence, and nothing is stored', async () => {
    vi.stubEnv('PDF_TEMPLATE_BASE_URL', undefined)
    mockValidate.mockResolvedValueOnce({
      valid: false,
      error: 'Invalid PDF: Expected a scan of 2 pages, but found 3.',
    })

    const res = await processScan(SCAN)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'Invalid PDF: Expected a scan of 2 pages, but found 3.',
    })
    expect(mockUpload).not.toHaveBeenCalled()
    expect(mockWrap).not.toHaveBeenCalled()
  })

  it('hands the checker the scan itself', async () => {
    vi.stubEnv('PDF_TEMPLATE_BASE_URL', undefined)

    await processScan(SCAN)

    expect(mockValidate).toHaveBeenCalledTimes(1)
    expect(Array.from(new Uint8Array(mockValidate.mock.calls[0][0] as ArrayBuffer))).toEqual(SCAN)
  })
})

describe('POST /api/ortho-consent/process — with a template address configured', () => {
  const SCAN = [37, 80, 68, 70, 45, 49, 46, 55, 10, 1, 2, 3]
  const WRAPPED = [9, 9, 9, 9, 9, 9]

  it('still wraps the scan in the pages from that address, and stores the wrapped form', async () => {
    mockWrap.mockResolvedValueOnce(Buffer.from(WRAPPED))

    const res = await processScan(SCAN)

    expect(res.status).toBe(200)
    expect(mockWrap).toHaveBeenCalledTimes(1)
    const [scan, base] = mockWrap.mock.calls[0]
    expect(Array.from(new Uint8Array(scan as ArrayBuffer))).toEqual(SCAN)
    expect(base).toBe('https://templates.example.test')
    expect(Array.from(mockUpload.mock.calls[0][2] as Buffer)).toEqual(WRAPPED)
  })

  it('reads the address without the spaces round it', async () => {
    vi.stubEnv('PDF_TEMPLATE_BASE_URL', '  https://templates.example.test/pdf  ')

    await processScan(SCAN)

    expect(mockWrap.mock.calls[0][1]).toBe('https://templates.example.test/pdf')
  })

  it('answers the checker’s sentence for a scan of the wrong length, and stores nothing', async () => {
    mockValidate.mockResolvedValueOnce({
      valid: false,
      error: 'Invalid PDF: Expected a scan of 2 pages, but found 1.',
    })

    const res = await processScan(SCAN)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'Invalid PDF: Expected a scan of 2 pages, but found 1.',
    })
    expect(mockWrap).not.toHaveBeenCalled()
    expect(mockUpload).not.toHaveBeenCalled()
  })

  it('a failure fetching the pages is the route’s 500, and nothing is stored', async () => {
    mockWrap.mockRejectedValueOnce(new Error('Failed to fetch template: cover.pdf'))

    const res = await processScan(SCAN)

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Process failed' })
    expect(mockUpload).not.toHaveBeenCalled()
  })
})

/**
 * Fix round 1 (review M5): a file a user uploads goes through `validateUpload` (the repo's rule: its name,
 * its declared type, its size and its first bytes must agree). The route used to read only the declared
 * type, so a file called `scan.pdf` that was a web page, or a PDF with something in front of its `%PDF`
 * header, was stored as it was where the unwrapped branch keeps the uploader's own bytes.
 */
describe('POST /api/ortho-consent/process — the file itself is checked', () => {
  const pdfNamed = (bytes: number[], name = 'scan.pdf', type = 'application/pdf') =>
    new File([new Uint8Array(bytes)], name, { type })
  const PDF_HEAD = [37, 80, 68, 70, 45, 49, 46, 55, 10] // "%PDF-1.7\n"
  const fetchSpy = vi.fn()
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubEnv('PDF_TEMPLATE_BASE_URL', undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** Refused with a sentence, and nothing was checked for pages, stored or fetched. */
  async function expectRefused(res: Response) {
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error?: unknown }
    expect(typeof body.error).toBe('string')
    expect((body.error as string).length).toBeGreaterThan(0)
    expect(JSON.stringify(body)).not.toMatch(/stack|\bat\b .*\(/)
    expect(mockValidate).not.toHaveBeenCalled()
    expect(mockWrap).not.toHaveBeenCalled()
    expect(mockUpload).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
    return body.error as string
  }

  it('refuses a file whose bytes do not start with the PDF magic number, though its name and type say PDF', async () => {
    const error = await expectRefused(
      await processFile(pdfNamed([60, 104, 116, 109, 108, 62, 60, 47, 104, 116, 109, 108, 62]))
    )

    // Says what is wrong with the file, not just that something is.
    expect(error).toMatch(/pdf/i)
  })

  it('refuses a PDF with something in front of its header: the magic number is read at byte 0', async () => {
    await expectRefused(await processFile(pdfNamed([10, 10, ...PDF_HEAD, 1, 2, 3])))
  })

  it('refuses a name whose extension is not .pdf, though the declared type is PDF', async () => {
    await expectRefused(await processFile(pdfNamed([...PDF_HEAD, 1, 2, 3], 'scan.png')))
  })

  it('refuses an empty file', async () => {
    await expectRefused(await processFile(pdfNamed([])))
  })

  it('refuses a file over the upload ceiling (25 MB) with the size sentence', async () => {
    const big = new Uint8Array(26 * 1024 * 1024)
    big.set(PDF_HEAD)

    const error = await expectRefused(
      await processFile(new File([big], 'scan.pdf', { type: 'application/pdf' }))
    )

    expect(error).toMatch(/too large.*25/i)
  })

  it('still takes a file that starts with the magic number, and stores its bytes as they are', async () => {
    const scan = [...PDF_HEAD, 1, 2, 3, 4]

    const res = await processFile(pdfNamed(scan))

    expect(res.status).toBe(200)
    expect(mockValidate).toHaveBeenCalledTimes(1)
    expect(Array.from(mockUpload.mock.calls[0][2] as Buffer)).toEqual(scan)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('checks the file whether or not a template address is configured', async () => {
    vi.stubEnv('PDF_TEMPLATE_BASE_URL', 'https://templates.example.test')

    await expectRefused(await processFile(pdfNamed([1, 2, 3, 4, 5, 6, 7, 8])))
  })
})

describe('POST /api/ortho-consent/process — when storing fails', () => {
  it('answers the sentence and logs the error with where it happened, never its stack to the browser', async () => {
    const failure = new Error('R2 refused the write: bucket secret-bucket-name')
    mockUpload.mockRejectedValueOnce(failure)

    const res = await processScan([37, 80, 68, 70, 45, 49, 46, 55, 10, 1, 2, 3])

    expect(res.status).toBe(500)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ error: 'Process failed' })
    expect(text).not.toMatch(/secret-bucket-name|stack/)
    expect(vi.mocked(logError)).toHaveBeenCalledTimes(1)
    const [logged, context] = vi.mocked(logError).mock.calls[0]
    expect(logged).toBe(failure)
    expect(JSON.stringify(context)).toContain('ortho-consent')
  })

  it('logs a failed fetch of the template pages too', async () => {
    const failure = new Error('Failed to fetch template: cover.pdf')
    mockWrap.mockRejectedValueOnce(failure)

    const res = await processScan([37, 80, 68, 70, 45, 49, 46, 55, 10, 1, 2, 3])

    expect(res.status).toBe(500)
    expect(vi.mocked(logError).mock.calls[0][0]).toBe(failure)
  })

  it('logs nothing for a refusal: only an unexpected failure is an error', async () => {
    mockValidate.mockResolvedValueOnce({
      valid: false,
      error: 'Invalid PDF: Expected a scan of 2 pages, but found 3.',
    })

    await processScan([37, 80, 68, 70, 45, 49, 46, 55, 10, 1, 2, 3])

    expect(vi.mocked(logError)).not.toHaveBeenCalled()
  })
})
