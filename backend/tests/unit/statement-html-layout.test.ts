/**
 * Task 8.22-E-5 (P2-223) — the statement PDF's document title, and its totals block staying whole.
 *
 * Seen live on a two-page statement: "Opening balance" sat alone at the foot of page 1 and "Charges ... Closing
 * balance" began page 2, so the block that shows the statement adding up was split by the page break; and the
 * PDF viewer's title bar read "about:blank" because the document carried no <title> (Chromium names the PDF
 * from it). `renderStatementHtml` is the one place both the clinic's Statements tab and the patient app's
 * statement are built, so both are fixed here.
 *
 * Pure and DB-free: the HTML is read as text. The figures and their order are pinned by `statement-html.test.ts`
 * and (against the real database) `tests/integration/patient-statement-reconciliation.test.ts`; nothing about
 * them changes.
 */
import { describe, expect, it } from 'vitest'
import { renderStatementHtml, type StatementPdfInput } from '../../src/lib/statement-html'

const TOTALS = {
  charges: 60000,
  received: 68000,
  reversed: 8000,
  refunds: 0,
  creditNotes: 0,
  adjustments: 0,
  closing: 0,
}

function render(over: Partial<StatementPdfInput> = {}): string {
  return renderStatementHtml({
    clinicName: 'Denel Dental',
    clinicPhone: '0302 000 000',
    clinicAddress: 'Accra',
    patientName: 'Ama Mensah',
    patientIdDisplay: '#FDM000001',
    fromDate: new Date('2026-11-01T00:00:00.000Z'),
    toDate: new Date('2026-11-10T23:59:59.999Z'),
    entries: [],
    opening: 0,
    totals: TOTALS,
    amountDue: 0,
    creditOnAccount: 0,
    generatedAt: new Date('2026-11-11T09:00:00.000Z'),
    generatedByName: 'Reception',
    ...over,
  })
}

/** The text of the <title>, with the entities a browser would decode read back. */
function titleOf(html: string): string | null {
  const match = html.match(/<title>([\s\S]*?)<\/title>/)
  if (!match) return null
  return match[1]
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

/** The declarations of the first CSS rule whose selector is exactly `selector`, or null. */
function declarationsOf(html: string, selector: string): string | null {
  const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? ''
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return style.match(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? null
}

describe('the document title', () => {
  it('names the statement, the patient and the period, in plain words', () => {
    const title = titleOf(render())

    expect(title).toBe('Statement — Ama Mensah, 2026-11-01 to 2026-11-10')
  })

  it('says "all activity" for the patient’s own copy, which has no start, and never 1970', () => {
    const title = titleOf(render({ fromDate: null, toDate: new Date('2026-11-12T10:00:00.000Z') }))

    expect(title).toBe('Statement — Ama Mensah, all activity to 2026-11-12')
    expect(title).not.toContain('1970')
  })

  it('carries no id: not the patient code, not an invoice or payment number', () => {
    const title = titleOf(render())

    expect(title).toBeTruthy()
    expect(title).not.toContain('FDM')
    expect(title).not.toContain('#')
    expect(title).not.toMatch(/INV-|PMT-|[0-9a-f]{8}-[0-9a-f]{4}-/i)
  })

  it('is in the head, once, so the browser names the document from it', () => {
    const html = render()

    expect(html.match(/<title>/g)).toHaveLength(1)
    expect(html.indexOf('<title>')).toBeLessThan(html.indexOf('</head>'))
    expect(html.indexOf('<title>')).toBeLessThan(html.indexOf('<body>'))
  })

  it('writes a name somebody typed as text, never as markup', () => {
    const html = render({ patientName: '<b>Ama & "Kofi"</b>' })

    expect(html).toContain(
      '<title>Statement &mdash; &lt;b&gt;Ama &amp; &quot;Kofi&quot;&lt;/b&gt;, '
    )
    expect(html).not.toMatch(/<title>[^<]*<b>/)
    expect(titleOf(html)).toBe('Statement — <b>Ama & "Kofi"</b>, 2026-11-01 to 2026-11-10')
  })
})

describe('the totals block', () => {
  const html = render()
  const block = html.match(/<section class="totals-block">([\s\S]*?)<\/section>/)?.[1] ?? ''

  it('is one block that is never split by a page break', () => {
    const rule = declarationsOf(html, '.totals-block')

    expect(rule).not.toBeNull()
    // Not preceded by "page-" or any other word character or hyphen: `page-break-inside: avoid` contains
    // "break-inside: avoid" and used to satisfy this alone, so dropping the modern property went unseen.
    expect(rule).toMatch(/(?<![-\w])break-inside:\s*avoid/)
    // The older name, for a renderer that has not learned the new one.
    expect(rule).toMatch(/page-break-inside:\s*avoid/)
  })

  it('holds every row of the totals, from Opening balance to Closing balance, and the note under them', () => {
    expect(block).not.toBe('')
    for (const label of [
      'Opening balance',
      'Charges',
      'Payments received',
      'Payments reversed',
      'Refunds',
      'Credit notes',
      'Closing balance',
    ]) {
      expect(block, label).toContain(`<span>${label}</span>`)
    }
    expect(block).toContain(
      'The closing balance is where your account stood at the end of this period.'
    )
  })

  it('does not take the table with it: a long statement still runs over as many pages as it needs', () => {
    expect(block).not.toBe('')
    expect(block).not.toContain('<table')
    expect(block).not.toContain('<tr')
  })

  it('keeps the figures and their order exactly as they were', () => {
    const labels = [
      ...block.matchAll(/<span>([^<]+)<\/span><span class="num[^"]*">([^<]*)<\/span>/g),
    ].map((m) => [m[1], m[2].replace('&minus;', '-')])

    expect(labels).toEqual([
      ['Opening balance', 'GHS 0.00'],
      ['Charges', '+GHS 600.00'],
      ['Payments received', '-GHS 680.00'],
      ['Payments reversed', '+GHS 80.00'],
      ['Refunds', '+GHS 0.00'],
      ['Credit notes', '-GHS 0.00'],
      ['Closing balance', 'GHS 0.00'],
    ])
  })

  it('shows a clinic adjustment inside the same block, between Credit notes and Closing balance, when there is one', () => {
    const adjusted = render({ totals: { ...TOTALS, adjustments: -1500, closing: -1500 } })
    const inside = adjusted.match(/<section class="totals-block">([\s\S]*?)<\/section>/)?.[1] ?? ''

    expect(inside.indexOf('Credit notes')).toBeLessThan(
      inside.indexOf('Credit adjusted by the clinic')
    )
    expect(inside.indexOf('Credit adjusted by the clinic')).toBeLessThan(
      inside.indexOf('Closing balance')
    )
  })
})
