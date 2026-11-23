/**
 * Task 8.16 (P2-39) — the consent scan's page check, and the wrapped form an operator may still configure.
 *
 * Real PDFs (built with pdf-lib, each page given a width of its own so the order of a composed form can be
 * read back), and a stand-in for `fetch`. No network, no database.
 *
 *   validateConsentFormUpload   a scan has exactly two pages. Its refusal used to say "Expected 2 pages
 *                               (signed pages 1 and 5)", the numbering of the old Framada form, which has
 *                               left the app; it now says only what is checked.
 *   processUploadedConsentForm  unchanged: cover + the scan's page 1 + template pages 2, 3, 4 + the scan's
 *                               page 2, fetched from `<base>/<name>`. The route calls it only when
 *                               `PDF_TEMPLATE_BASE_URL` is set; without it the scan is stored as it is
 *                               (tests/routes/ortho-consent-process.test.ts).
 */
import { PDFDocument } from 'pdf-lib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { processUploadedConsentForm, validateConsentFormUpload } from '../../src/lib/pdf-utils'

/**
 * A PDF with one page per width, each page 100 high, as the Buffer the checker and the composer take
 * (pdf-lib's `save()` answers a bare `Uint8Array`, which their `ArrayBuffer | Buffer` parameter refuses).
 */
async function pdfOf(widths: number[]): Promise<Buffer> {
  const doc = await PDFDocument.create()
  for (const width of widths) doc.addPage([width, 100])
  return Buffer.from(await doc.save())
}

/** The widths of a PDF's pages, in order. */
async function widthsOf(bytes: Uint8Array | Buffer): Promise<number[]> {
  const doc = await PDFDocument.load(bytes)
  return doc.getPages().map((page) => Math.round(page.getWidth()))
}

afterEach(() => vi.unstubAllGlobals())

describe('validateConsentFormUpload', () => {
  it('accepts a scan of exactly two pages', async () => {
    expect(await validateConsentFormUpload(await pdfOf([500, 600]))).toEqual({ valid: true })
  })

  it('refuses a scan of another length with a sentence that names no page of any form', async () => {
    for (const widths of [[500], [500, 600, 700], [500, 600, 700, 800, 900]]) {
      const found = widths.length

      const result = await validateConsentFormUpload(await pdfOf(widths))

      expect(result).toEqual({
        valid: false,
        error: `Invalid PDF: Expected a scan of 2 pages, but found ${found}.`,
      })
    }
  })

  it('does not speak of the old form: no "signed pages 1 and 5", no template', async () => {
    const result = await validateConsentFormUpload(await pdfOf([500]))

    expect(result.error).not.toMatch(/pages 1 and 5|signed|template|framada/i)
  })

  it('says a file that is no PDF is corrupted', async () => {
    expect(await validateConsentFormUpload(Buffer.from([1, 2, 3, 4]))).toEqual({
      valid: false,
      error: 'Invalid PDF file or corrupted PDF.',
    })
  })
})

describe('processUploadedConsentForm (used only when a template address is configured)', () => {
  /** A stand-in `fetch` that answers each page by name with a one-page PDF of its own width. */
  function stubTemplates(missing?: string) {
    const widths: Record<string, number> = {
      'cover.pdf': 111,
      '2.pdf': 222,
      '3.pdf': 333,
      '4.pdf': 444,
    }
    const fetchStub = vi.fn(async (url: string) => {
      const name = url.split('/').pop() as string
      if (name === missing) return new Response('no such page', { status: 404 })
      return new Response(await pdfOf([widths[name]]))
    })
    vi.stubGlobal('fetch', fetchStub)
    return fetchStub
  }

  it('builds cover, the scan’s page 1, template pages 2, 3 and 4, then the scan’s page 2', async () => {
    const fetchStub = stubTemplates()
    const scan = await pdfOf([500, 600])

    const composed = await processUploadedConsentForm(scan, 'https://templates.example.test/pdf')

    expect(await widthsOf(composed)).toEqual([111, 500, 222, 333, 444, 600])
    expect(fetchStub.mock.calls.map((call) => call[0])).toEqual([
      'https://templates.example.test/pdf/cover.pdf',
      'https://templates.example.test/pdf/2.pdf',
      'https://templates.example.test/pdf/3.pdf',
      'https://templates.example.test/pdf/4.pdf',
    ])
  })

  it('fails, naming the page, when one cannot be fetched', async () => {
    stubTemplates('3.pdf')

    await expect(
      processUploadedConsentForm(await pdfOf([500, 600]), 'https://templates.example.test')
    ).rejects.toThrow('Failed to fetch template: 3.pdf')
  })
})
