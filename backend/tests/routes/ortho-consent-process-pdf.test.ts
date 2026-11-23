/**
 * `POST /api/ortho-consent/process` with REAL PDFs, end to end through the route (Task 8.16, fix round 1).
 *
 * tests/routes/ortho-consent-process.test.ts stands in for the page counter and the composer to pin the
 * route's own decisions. Here nothing between the request and the storage is faked: the file check
 * (`validateUpload`), the two-page check and the composition run for real over PDFs built with pdf-lib
 * (each page given a width of its own, so the order of what was stored can be read back). Only the
 * storage and the network are stand-ins.
 *
 *   no template address  -> the scan is stored BYTE FOR BYTE, nothing fetched
 *   a template address   -> cover + the scan's page 1 + pages 2, 3, 4 + the scan's page 2 (six pages)
 *   a file that is not a two-page PDF, or whose first bytes are not the PDF header -> 400, nothing stored
 */

import { Hono } from 'hono'
import { PDFDocument } from 'pdf-lib'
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
vi.mock('../../src/lib/storage-router', () => ({
  uploadToCategory: vi.fn(async (_category: string, key: string) => ({
    url: `private-file://r2/${key}#t`,
  })),
}))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { uploadToCategory } from '../../src/lib/storage-router'
import { orthoConsentApp } from '../../src/routes/ortho-consent'

const mockUpload = vi.mocked(uploadToCategory)
const app = new Hono<HonoEnv>()
app.route('/api/ortho-consent', orthoConsentApp)

/** A PDF with one page per width, each page 100 high. */
async function pdfOf(widths: number[]): Promise<Buffer> {
  const doc = await PDFDocument.create()
  for (const width of widths) doc.addPage([width, 100])
  return Buffer.from(await doc.save())
}
async function widthsOf(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes)
  return doc.getPages().map((page) => Math.round(page.getWidth()))
}

function post(bytes: Uint8Array, name = 'scan.pdf', type = 'application/pdf') {
  const form = new FormData()
  form.append('file', new File([bytes], name, { type }))
  form.append('patientName', 'Ama Mensah')
  return app.request('/api/ortho-consent/process', { method: 'POST', body: form })
}
const stored = () => mockUpload.mock.calls[0][2] as Buffer

const fetchStub = vi.fn()
beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub)
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: 'u-1',
    email: 'staff@deneldental.com',
    name: 'Staff',
    role: 'user',
    roleId: 'receptionist',
  })
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('with no template address', () => {
  beforeEach(() => {
    vi.stubEnv('PDF_TEMPLATE_BASE_URL', undefined)
  })

  it('a real two-page scan is stored byte for byte, and nothing is fetched', async () => {
    const scan = await pdfOf([500, 600])

    const res = await post(scan)

    expect(res.status).toBe(200)
    expect(mockUpload).toHaveBeenCalledTimes(1)
    expect(Buffer.compare(stored(), scan)).toBe(0)
    expect(await widthsOf(stored())).toEqual([500, 600])
    expect(fetchStub).not.toHaveBeenCalled()
    // Stored privately as a PDF, under a name the server made.
    expect(mockUpload.mock.calls[0][0]).toBe('patient_records')
    expect(mockUpload.mock.calls[0][1]).toMatch(
      /^consent-forms\/ama_mensah_\d{2}[a-z]{3}\d{4}-[0-9a-f]{16}\.pdf$/
    )
    expect(mockUpload.mock.calls[0][3]).toBe('application/pdf')
  })

  it('a scan of one page, or of three, is refused with the sentence, and nothing is stored', async () => {
    for (const widths of [[500], [500, 600, 700]]) {
      const res = await post(await pdfOf(widths))

      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({
        error: `Invalid PDF: Expected a scan of 2 pages, but found ${widths.length}.`,
      })
    }
    expect(mockUpload).not.toHaveBeenCalled()
  })

  it('a web page named scan.pdf is refused, and nothing is stored', async () => {
    const page = new TextEncoder().encode('<html><script>alert(1)</script></html>')

    const res = await post(page)

    expect(res.status).toBe(400)
    expect(mockUpload).not.toHaveBeenCalled()
  })

  it('a real two-page PDF with bytes in front of its header is refused: pdf-lib could read it, the check does not take it', async () => {
    const scan = await pdfOf([500, 600])
    // The PDF is whole and readable, only not at byte 0.
    const polyglot = Buffer.concat([Buffer.from('GIF89a<script>alert(1)</script>\n'), scan])
    expect(await widthsOf(polyglot)).toEqual([500, 600])

    const res = await post(polyglot)

    expect(res.status).toBe(400)
    expect(mockUpload).not.toHaveBeenCalled()
  })
})

describe('with a template address configured', () => {
  beforeEach(() => {
    vi.stubEnv('PDF_TEMPLATE_BASE_URL', 'https://templates.example.test/pdf')
    const widths: Record<string, number> = {
      'cover.pdf': 111,
      '2.pdf': 222,
      '3.pdf': 333,
      '4.pdf': 444,
    }
    fetchStub.mockImplementation(async (url: string) => {
      const name = url.split('/').pop() as string
      return new Response(await pdfOf([widths[name]]))
    })
  })

  it('stores the scan between the cover and the template pages: six pages, in the old order', async () => {
    const res = await post(await pdfOf([500, 600]))

    expect(res.status).toBe(200)
    expect(await widthsOf(stored())).toEqual([111, 500, 222, 333, 444, 600])
    expect(fetchStub).toHaveBeenCalledTimes(4)
  })

  it('still refuses a file that is not a PDF before fetching anything', async () => {
    const res = await post(new TextEncoder().encode('not a pdf at all'))

    expect(res.status).toBe(400)
    expect(fetchStub).not.toHaveBeenCalled()
    expect(mockUpload).not.toHaveBeenCalled()
  })
})
