/**
 * statement-html.ts — build the HTML for a patient statement of account.
 *
 * Rendered to PDF by `pdf-render.ts` (Puppeteer). Everything is inlined (no
 * external CSS/fonts/images) so the headless browser needs no network. Replaces
 * the hand-drawn pdf-lib layout in `statement-pdf.ts` — HTML/CSS is far easier
 * to evolve, paginates itself, and matches the on-screen look.
 *
 * It draws what `buildStatementLines` (statement-lines.ts) worked out: a net-position
 * statement with an opening balance, one line per money movement with the running
 * balance after it, and totals that add up to the closing balance (Task 8.6, P2-21).
 */

import type { StatementEntry, StatementTotals } from './statement-lines'

export type { StatementEntry, StatementTotals } from './statement-lines'

export interface StatementPdfInput {
  clinicName: string
  clinicPhone: string | null
  clinicAddress: string | null
  patientName: string
  patientIdDisplay: string | null // e.g. '#FDM000001'
  /**
   * The start of the period. `null` means "all activity": the patient's own copy has no start, and used
   * to print the epoch ("1970-01-01 -") as one.
   */
  fromDate: Date | null
  toDate: Date
  entries: StatementEntry[]
  /** The balance at the start of the period (pesewas). Positive = the patient owes. */
  opening: number
  totals: StatementTotals
  /**
   * Authoritative balance owed *now* — Σ remaining balance of outstanding
   * invoices (same as the ledger/profile). NOT derived from the line balances,
   * which end where the period ends. Positive = owed; 0 = settled.
   */
  amountDue: number
  /** The patient's credit on account (the wallet), pesewas. */
  creditOnAccount: number
  generatedAt: Date
  generatedByName: string
}

/** Escape untrusted text before interpolating into HTML. */
function esc(value: string | null | undefined): string {
  if (value == null) return ''
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Integer CENTS in — statement amounts are money columns. */
function formatGhs(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents) / 100
  const [whole, frac = '00'] = abs.toFixed(2).split('.')
  const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}GHS ${withCommas}.${frac}`
}

function formatDate(d: Date): string {
  const yyyy = d.getUTCFullYear()
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function formatDateTime(d: Date): string {
  return `${formatDate(d)} ${String(d.getUTCHours()).padStart(2, '0')}:${String(
    d.getUTCMinutes()
  ).padStart(2, '0')} UTC`
}

export function renderStatementHtml(input: StatementPdfInput): string {
  const {
    clinicName,
    clinicPhone,
    clinicAddress,
    patientName,
    patientIdDisplay,
    fromDate,
    toDate,
    entries,
    opening,
    totals,
    amountDue,
    creditOnAccount,
    generatedAt,
    generatedByName,
  } = input

  // The period, as the header and the details block both say it.
  const period = fromDate
    ? `${esc(formatDate(fromDate))} &ndash; ${esc(formatDate(toDate))}`
    : `All activity to ${esc(formatDate(toDate))}`

  // A line's effect on what the patient owes: a plus adds to it, a minus takes from it, a dash is a note.
  const effectCell = (effect: number): string => {
    if (effect === 0) return '<span class="amt note">&ndash;</span>'
    const cls = effect > 0 ? 'owe' : 'less'
    const sign = effect > 0 ? '+' : '&minus;'
    return `<span class="amt ${cls}">${sign}${esc(formatGhs(Math.abs(effect)))}</span>`
  }

  // A figure of the totals block, with the sign the line that makes it up has.
  const signedTotal = (cents: number, sign: '+' | '-'): string =>
    `${sign === '+' ? '+' : '&minus;'}${esc(formatGhs(Math.abs(cents)))}`
  const adjusted = (cents: number): string => signedTotal(cents, cents < 0 ? '-' : '+')
  const totalsRow = (label: string, value: string, cls = ''): string =>
    `<div class="row ${cls}"><span>${esc(label)}</span><span class="num">${value}</span></div>`

  // Authoritative — passed in from the invoice balances, not derived from rows.
  const owes = amountDue > 0
  const dueLabel = owes ? 'Amount due now' : 'No balance due'
  const dueValue = formatGhs(owes ? amountDue : 0)

  const openingRow = `<tr class="opening">
              <td class="nowrap">${fromDate ? esc(formatDate(fromDate)) : ''}</td>
              <td><div class="row-type">Opening balance</div></td>
              <td class="amt"></td>
              <td class="bal">${esc(formatGhs(opening))}</td>
            </tr>`

  const lineRows =
    entries.length === 0
      ? `<tr><td colspan="4" class="empty">No account activity during this period.</td></tr>`
      : entries
          .map(
            (e: StatementEntry) => `<tr${e.effect === 0 ? ' class="note-row"' : ''}>
              <td class="nowrap">${esc(formatDate(new Date(e.at)))}</td>
              <td>
                <div class="row-type">${esc(e.type)}${e.reference ? ` <span class="ref">${esc(e.reference)}</span>` : ''}</div>
                <div class="row-desc">${esc(e.description)}</div>
              </td>
              <td class="amt">${effectCell(e.effect)}</td>
              <td class="bal">${esc(formatGhs(e.balanceAfter))}</td>
            </tr>`
          )
          .join('')

  const clinicMeta = [clinicAddress, clinicPhone].filter(Boolean).map(esc).join(' &middot; ')

  // The document's own name: Chromium names the PDF from its <title>, and a viewer without one shows
  // "about:blank" in its title bar. Plain words, no ids (Task 8.22-E-5, P2-223).
  const documentTitle = fromDate
    ? `Statement &mdash; ${esc(patientName)}, ${esc(formatDate(fromDate))} to ${esc(formatDate(toDate))}`
    : `Statement &mdash; ${esc(patientName)}, all activity to ${esc(formatDate(toDate))}`

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${documentTitle}</title>
<style>
  @page { size: A4; }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #1f2937; font-size: 12px; margin: 0; -webkit-print-color-adjust: exact;
  }
  .header { display: flex; justify-content: space-between; align-items: flex-start;
    border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 16px; }
  .clinic-name { font-size: 18px; font-weight: 700; color: #0f172a; }
  .clinic-meta { font-size: 10px; color: #6b7280; margin-top: 3px; }
  .doc-title { text-align: right; }
  .doc-title h1 { font-size: 15px; margin: 0; color: #0f172a; letter-spacing: .04em; text-transform: uppercase; }
  .doc-title .period { font-size: 10px; color: #6b7280; margin-top: 4px; }
  .meta-grid { display: flex; gap: 40px; margin-bottom: 14px; }
  .meta-block .label { font-size: 9px; text-transform: uppercase; letter-spacing: .06em; color: #9ca3af; }
  .meta-block .value { font-size: 12px; font-weight: 600; color: #111827; margin-top: 2px; }
  /* Amount-due callout */
  .due { display: flex; justify-content: space-between; align-items: center;
    border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px 16px; margin-bottom: 8px;
    background: ${owes ? '#fef2f2' : '#ecfdf5'}; }
  .due .label { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: #6b7280; }
  .due .value { font-size: 20px; font-weight: 700;
    color: ${owes ? '#dc2626' : '#059669'}; font-variant-numeric: tabular-nums; }
  /* Credit on account, beside it */
  .credit-line { display: flex; justify-content: space-between; align-items: center;
    border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px 16px; margin-bottom: 8px; background: #f8fafc; }
  .credit-line .label { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: #6b7280; }
  .credit-line .value { font-size: 14px; font-weight: 700; color: #0f172a; font-variant-numeric: tabular-nums; }
  /* Legend */
  .legend { font-size: 9.5px; color: #6b7280; margin: 0 0 14px; }
  .legend b.less { color: #059669; }
  .legend b.owe { color: #dc2626; }
  table { width: 100%; border-collapse: collapse; }
  thead th { text-align: left; font-size: 9px; text-transform: uppercase; letter-spacing: .05em;
    color: #6b7280; border-bottom: 1px solid #e5e7eb; padding: 6px 8px; }
  tbody td { padding: 7px 8px; border-bottom: 1px solid #f1f5f9; font-size: 11px; vertical-align: top; }
  th.amt, th.bal, td.amt, td.bal { text-align: right; white-space: nowrap; }
  td.bal { font-variant-numeric: tabular-nums; font-weight: 600; color: #0f172a; }
  td.nowrap { white-space: nowrap; }
  tr.opening td { background: #f8fafc; font-weight: 600; }
  tr.note-row .row-type { font-weight: 500; color: #6b7280; }
  .row-type { font-weight: 600; color: #111827; }
  .row-type .ref { font-weight: 400; font-size: 10px; color: #6b7280; margin-left: 4px; }
  .row-desc { font-size: 10px; color: #6b7280; margin-top: 1px; }
  .amt { font-variant-numeric: tabular-nums; font-weight: 600; }
  .amt.owe { color: #dc2626; }
  .amt.less { color: #059669; }
  .amt.note { color: #9ca3af; font-weight: 400; }
  td.empty { text-align: center; color: #9ca3af; padding: 24px; }
  .totals { margin-top: 16px; margin-left: auto; width: 300px; }
  .totals .row { display: flex; justify-content: space-between; padding: 5px 8px; font-size: 11px; }
  .totals .row .num { font-variant-numeric: tabular-nums; }
  .totals .row.grand { border-top: 2px solid #0f172a; margin-top: 4px; font-weight: 700; font-size: 13px; color: #0f172a; }
  .note-text { font-size: 9.5px; color: #6b7280; margin: 8px 0 0; text-align: right; }
  /* The block that shows the statement adding up stays whole: a page break never leaves "Opening balance" alone
     at the foot of one page and the rest on the next. The older name is for a renderer that does not know the new one. */
  .totals-block { break-inside: avoid; page-break-inside: avoid; }
  .footer { margin-top: 26px; padding-top: 10px; border-top: 1px solid #e5e7eb;
    font-size: 9px; color: #9ca3af; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="clinic-name">${esc(clinicName)}</div>
      ${clinicMeta ? `<div class="clinic-meta">${clinicMeta}</div>` : ''}
    </div>
    <div class="doc-title">
      <h1>Account Statement</h1>
      <div class="period">${period}</div>
    </div>
  </div>

  <div class="meta-grid">
    <div class="meta-block">
      <div class="label">Patient</div>
      <div class="value">${esc(patientName)}</div>
      ${patientIdDisplay ? `<div class="clinic-meta">${esc(patientIdDisplay)}</div>` : ''}
    </div>
    <div class="meta-block">
      <div class="label">Statement Period</div>
      <div class="value">${period}</div>
    </div>
  </div>

  <div class="due">
    <span class="label">${esc(dueLabel)}</span>
    <span class="value">${esc(dueValue)}</span>
  </div>
  <div class="credit-line">
    <span class="label">Credit on account</span>
    <span class="value">${esc(formatGhs(creditOnAccount))}</span>
  </div>
  <p class="legend">
    <b class="owe">+ amounts</b> add to what you owe (charges, payments reversed, refunds paid to you) &middot;
    <b class="less">&minus; amounts</b> reduce it (payments, credit notes, credit added to your account) &middot;
    a balance with a minus sign is credit in your favour.
  </p>

  <table>
    <thead>
      <tr>
        <th>Date</th>
        <th>Description</th>
        <th class="amt">Amount</th>
        <th class="bal">Balance</th>
      </tr>
    </thead>
    <tbody>
      ${openingRow}
      ${lineRows}
    </tbody>
  </table>

  <section class="totals-block">
    <div class="totals">
      ${totalsRow('Opening balance', esc(formatGhs(opening)))}
      ${totalsRow('Charges', signedTotal(totals.charges, '+'))}
      ${totalsRow('Payments received', signedTotal(totals.received, '-'))}
      ${totalsRow('Payments reversed', signedTotal(totals.reversed, '+'))}
      ${totalsRow('Refunds', signedTotal(totals.refunds, '+'))}
      ${totalsRow('Credit notes', signedTotal(totals.creditNotes, '-'))}
      ${totals.adjustments !== 0 ? totalsRow('Credit adjusted by the clinic', adjusted(totals.adjustments)) : ''}
      ${totalsRow('Closing balance', esc(formatGhs(totals.closing)), 'grand')}
    </div>
    <p class="note-text">The closing balance is where your account stood at the end of this period. What you owe today, and any credit you hold, are shown at the top of this page.</p>
  </section>

  <div class="footer">
    <span>Generated ${esc(formatDateTime(generatedAt))} by ${esc(generatedByName)}</span>
    <span>${esc(clinicName)}</span>
  </div>
</body>
</html>`
}
