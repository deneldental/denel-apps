import { formatDate } from '@/lib/utils'
import { escapeHtml } from '@/shared/utils/receipt-display'

/**
 * The printed prescription (Task 8.16, P2-18): the paper a pharmacy accepts.
 *
 * It carries the clinic block (name, address and phone from Clinic Info), the date the prescription was
 * WRITTEN (its own date, never the moment it is printed), the patient (name, age, printed ID), each drug
 * with dose, frequency, duration and quantity, "Prescribed by", the doctor's registration number, a
 * signature / stamp line, and no footer of anyone's. A fact the paper cannot do without but the system
 * does not have yet (the registration number, the prescriber, the date) leaves a blank line to write by
 * hand: never omitted, never the word "null".
 *
 * Every value that came from a person or from the database goes through `escapeHtml`: the document is
 * built as a string and written into a window.
 */

export interface PrescriptionDrug {
  medication: string
  dosage?: string
  frequency?: string
  duration?: string
  /** What to dispense: a number, whether or not the drug is one the inventory holds. */
  quantity?: number
  notes?: string
}

export interface PrescriptionPrintData {
  patientName: string
  /** Whole years; null or absent when the date of birth is not known (the line is left out). */
  patientAge?: number | null
  /** The patient's printed ID ("DD-0001"). */
  patientId?: string | null
  /** The doctor who wrote the prescription, as the server names them ("Dr. Efua Mensah"). */
  prescribedBy?: string | null
  registrationNumber?: string | null
  drugs: PrescriptionDrug[]
  notes?: string | null
  clinicName: string
  clinicPhone?: string | null
  clinicAddress?: string | null
  /** When the prescription was written: the stage's own `createdAt`, ISO text. */
  writtenAt: string
}

/** A line to write on by hand. */
const BLANK = '____________________'

function ageText(age: number | null | undefined): string | null {
  if (age == null || !Number.isFinite(age) || age < 0) return null
  const years = Math.floor(age)
  if (years < 1) return 'under 1 year'
  return years === 1 ? '1 year' : `${years} years`
}

/**
 * A value as the text it prints. A drug is free-form JSON, and an import or an API client may send a
 * number for a dose or a duration: nothing here may assume a string (`.trim()` on a number threw inside the
 * document build, after the window was open, and left a blank popup). A number is its digits; `null`,
 * `undefined`, a boolean, an object and a number that is no number are no text.
 */
function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/**
 * "5" is five days ("1" is one day); text the doctor wrote ("until finished") is kept as written; blank is no text.
 * The paper prints it, and the case page's prescription card reads it through the same rule (Task 8.22-F, P2-231).
 */
export function durationText(duration: unknown): string | null {
  const days = text(duration)
  if (!days) return null
  if (!Number.isFinite(Number(days))) return days
  return `${days} ${Number(days) === 1 ? 'day' : 'days'}`
}

/** One labelled row of the page; `value` is already safe HTML. */
const row = (label: string, value: string) =>
  `<div class="row"><span class="label">${label}</span><span class="value">${value}</span></div>`

function drugHtml(drug: PrescriptionDrug, index: number): string {
  const details: string[] = []
  const dosage = text(drug.dosage)
  const frequency = text(drug.frequency)
  const duration = durationText(drug.duration)
  if (dosage) details.push(`<span>Dosage: ${escapeHtml(dosage)}</span>`)
  if (frequency) details.push(`<span>Frequency: ${escapeHtml(frequency)}</span>`)
  if (duration) details.push(`<span>Duration: ${escapeHtml(duration)}</span>`)
  if (typeof drug.quantity === 'number' && Number.isFinite(drug.quantity) && drug.quantity > 0) {
    details.push(`<span>Quantity: ${escapeHtml(String(drug.quantity))}</span>`)
  }
  const notes = text(drug.notes)
  if (notes) details.push(`<span class="drug-notes">Notes: ${escapeHtml(notes)}</span>`)

  return `
    <div class="drug-item">
      <div class="drug-name">${index + 1}. ${escapeHtml(text(drug.medication))}</div>
      <div class="drug-details">${details.join('<br/>')}</div>
    </div>`
}

function buildHtml(data: PrescriptionPrintData, autoPrint: boolean): string {
  const phone = text(data.clinicPhone)
  const address = text(data.clinicAddress)
  const written = formatDate(data.writtenAt)
  const age = ageText(data.patientAge)
  const patientId = text(data.patientId)
  const notes = text(data.notes)
  // Only entries that are drugs: a null in a list from an import must not stop the others printing.
  const drugs = (Array.isArray(data.drugs) ? data.drugs : []).filter(
    (drug) => drug !== null && typeof drug === 'object'
  )

  return `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Prescription - ${escapeHtml(text(data.patientName))}</title>
        <style>
          body {
            font-family: 'Courier New', Courier, monospace;
            margin: 0;
            padding: 20px;
            color: #000;
            font-size: 14px;
            line-height: 1.4;
          }
          .container {
            max-width: 350px;
            margin: 0 auto;
            background: #fff;
          }
          .header {
            text-align: center;
            margin-bottom: 20px;
            padding-bottom: 10px;
          }
          .logo img {
            max-width: 120px;
            height: auto;
            margin-bottom: 10px;
            display: block;
            margin-left: auto;
            margin-right: auto;
          }
          .clinic-name {
            font-weight: bold;
            font-size: 16px;
            margin-bottom: 5px;
          }
          .clinic-phone,
          .clinic-address {
            font-size: 11px;
            line-height: 1.4;
          }
          .doc-title {
            font-size: 16px;
            font-weight: bold;
            margin-top: 10px;
            text-transform: uppercase;
            border-top: 1px dashed #000;
            border-bottom: 1px dashed #000;
            padding: 10px 0;
            display: block;
          }
          .doc-date {
            font-size: 12px;
            margin-top: 8px;
          }
          .content {
            margin-bottom: 20px;
            margin-top: 20px;
          }
          .row {
            display: flex;
            justify-content: space-between;
            gap: 12px;
            margin-bottom: 8px;
          }
          .label {
            font-weight: bold;
            white-space: nowrap;
          }
          .value {
            text-align: right;
            overflow-wrap: anywhere;
          }
          .drug-list {
            border-top: 1px dashed #000;
            border-bottom: 1px dashed #000;
            padding: 15px 0;
            margin: 20px 0;
          }
          .drug-item {
            margin-bottom: 15px;
          }
          .drug-name {
            font-weight: bold;
            font-size: 14px;
            margin-bottom: 2px;
            overflow-wrap: anywhere;
          }
          .drug-details {
            font-size: 12px;
            color: #333;
            overflow-wrap: anywhere;
          }
          .drug-notes {
            font-style: italic;
          }
          .sign-off {
            margin-top: 30px;
          }
          @media print {
            body { padding: 0.5cm; }
            .no-print { display: none; }
          }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <div class="logo">
              <img src="/logo.png" alt="Logo" onerror="this.style.display='none'"/>
            </div>
            <div class="clinic-name">${escapeHtml(text(data.clinicName))}</div>
            ${phone ? `<div class="clinic-phone">${escapeHtml(phone)}</div>` : ''}
            ${address ? `<div class="clinic-address">${escapeHtml(address)}</div>` : ''}
            <div class="doc-title">Prescription</div>
            <div class="doc-date">Date: ${escapeHtml(written || BLANK)}</div>
          </div>

          <div class="content">
            ${row('Patient:', escapeHtml(text(data.patientName)))}
            ${age ? row('Age:', escapeHtml(age)) : ''}
            ${patientId ? row('Patient ID:', escapeHtml(patientId)) : ''}
          </div>

          <div class="drug-list">
            ${drugs.map(drugHtml).join('')}
            ${drugs.length === 0 ? '<div class="drug-item">No prescriptions listed.</div>' : ''}
          </div>

          ${
            notes
              ? `
          <div class="content">
            <div class="row" style="flex-direction: column;">
              <span class="label">Notes:</span>
              <span class="value" style="text-align: left; font-size: 12px; margin-top: 5px;">${escapeHtml(notes)}</span>
            </div>
          </div>`
              : ''
          }

          <div class="sign-off">
            ${row('Prescribed by:', escapeHtml(text(data.prescribedBy) || BLANK))}
            ${row('Reg. No.:', escapeHtml(text(data.registrationNumber) || BLANK))}
            ${row('Signature / stamp:', BLANK)}
          </div>
        </div>

        ${
          autoPrint
            ? `
        <script>
          window.onload = function() {
            setTimeout(function() {
              window.print();
            }, 1000);
          }
        </script>`
            : ''
        }
      </body>
      </html>
    `
}

/**
 * Write the prescription into a window and (by default) ask the browser to print it. Pass the window
 * when it was opened already (a popup is trusted only inside the click that opens it); with none, one is
 * opened here. A blocked popup does nothing.
 */
export function generatePrescriptionReceipt(
  data: PrescriptionPrintData,
  autoPrint: boolean = true,
  existingWindow?: Window | null
) {
  const printWindow = existingWindow ?? window.open('', '_blank', 'width=400,height=800')
  if (!printWindow) return
  printWindow.document.open()
  printWindow.document.write(buildHtml(data, autoPrint))
  printWindow.document.close()
}
