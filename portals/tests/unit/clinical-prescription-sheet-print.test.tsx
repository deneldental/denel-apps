/**
 * Task 8.16 (P2-18) — what the prescription sheet hands the print.
 *
 * The sheet's Print button used to print the clinic's name from a build variable nobody sets, the TIME OF
 * THE CLICK as "generated at" (a locale string at that), and the prescriber's login name. A pharmacy needs
 * the clinic's real address and phone (Clinic Info), the day the prescription was written, the patient's
 * age and ID, and the doctor who wrote it with their registration number.
 *
 * The sheet is real. The print is a spy (its own document is pinned in prescription-print.test.ts), and
 * the branding is what Clinic Info would hold.
 */
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

// Only the print is a spy: the drug card on the sheet reads the paper's own `durationText` from the same module.
vi.mock('@/shared/utils/prescription-print', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/utils/prescription-print')>()),
  generatePrescriptionReceipt: vi.fn(),
}))
vi.mock('@/lib/branding-context', () => ({ useBranding: vi.fn() }))
vi.mock('@/lib/actions/drug-frequencies', () => ({
  getDrugFrequencies: vi.fn(async () => ({ success: true, data: [] })),
}))

import {
  ClinicalPrescriptionSheet,
  type PrescriptionStageRow,
} from '@/features/clinical/components/clinical-prescription-sheet'
import { useBranding } from '@/lib/branding-context'
import { generatePrescriptionReceipt } from '@/shared/utils/prescription-print'

const print = vi.mocked(generatePrescriptionReceipt)

const CLINIC = {
  name: 'Denel Dental Clinic',
  phones: ['0302 000 000', '0244 111 222'],
  address: '12 Oxford St, Accra',
}

function stage(over: Partial<PrescriptionStageRow> = {}): PrescriptionStageRow {
  return {
    id: 'stage-1',
    data: {
      medications: [
        {
          medication: 'Amoxicillin 500mg',
          dosage: '500mg',
          frequency: 'TDS',
          duration: '5',
          quantity: 21,
        },
      ],
      notes: 'After food',
    },
    createdAt: '2026-11-10T09:05:33.000Z',
    caseId: 'case-1',
    caseNumber: 'CASE-00001',
    patient: {
      id: 'pat-1',
      name: 'Ama Mensah',
      patientId: 'DD-0001',
      dateOfBirth: '2016-11-10T00:00:00.000Z',
    },
    createdByName: 'Efua M.',
    prescriber: { name: 'Dr. Efua Mensah', registrationNumber: 'MDC/12345' },
    ...over,
  }
}

/** Open the sheet on `s`, press Print, and return what the print was given. */
function printed(s: PrescriptionStageRow, branding: Record<string, unknown> = CLINIC) {
  vi.mocked(useBranding).mockReturnValue(branding as never)
  renderWithRouter(<ClinicalPrescriptionSheet stage={s} open onOpenChange={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: /print/i }))
  expect(print).toHaveBeenCalledTimes(1)
  return print.mock.calls[0][0]
}

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

describe('the Print button of the prescription sheet', () => {
  it('prints the clinic as Clinic Info holds it: its name, its first phone number and its address', () => {
    const data = printed(stage())

    expect(data.clinicName).toBe('Denel Dental Clinic')
    expect(data.clinicPhone).toBe('0302 000 000')
    expect(data.clinicAddress).toBe('12 Oxford St, Accra')
  })

  it('hands over no phone and no address when Clinic Info has none, so the print leaves those lines out', () => {
    const data = printed(stage(), { name: 'Denel Dental Clinic', phones: [], address: null })

    expect(data.clinicName).toBe('Denel Dental Clinic')
    expect(data.clinicPhone).toBeFalsy()
    expect(data.clinicAddress).toBeFalsy()
  })

  it("prints the prescription's own date, as the server sent it, not the moment of the click", () => {
    const data = printed(stage({ createdAt: '2026-11-10T09:05:33.000Z' }))

    // The old call handed over `new Date().toLocaleString()`: today's date and time, as locale text.
    expect(data.writtenAt).toBe('2026-11-10T09:05:33.000Z')
    expect(data).not.toHaveProperty('generatedAt')
  })

  it('prints the patient’s printed ID, and the age they were on the day it was written', () => {
    // Born 10 Nov 2016: on 9 Nov 2026 they are 9, not the 10 they are by the time it is reprinted.
    const data = printed(
      stage({
        createdAt: '2026-11-09T09:00:00.000Z',
        patient: {
          id: 'pat-1',
          name: 'Ama Mensah',
          patientId: 'DD-0001',
          dateOfBirth: '2016-11-10T00:00:00.000Z',
        },
      })
    )

    expect(data.patientName).toBe('Ama Mensah')
    expect(data.patientId).toBe('DD-0001')
    expect(data.patientAge).toBe(9)
  })

  it('prints the doctor who wrote it with their registration number', () => {
    const data = printed(stage())

    expect(data.prescribedBy).toBe('Dr. Efua Mensah')
    expect(data.registrationNumber).toBe('MDC/12345')
  })

  it('hands over no number for a doctor who has none, so the print leaves a line to write it on', () => {
    const data = printed(
      stage({ prescriber: { name: 'Dr. Efua Mensah', registrationNumber: null } })
    )

    expect(data.registrationNumber).toBeNull()
    expect(data.prescribedBy).toBe('Dr. Efua Mensah')
  })

  it('still prints from an older server that sends no prescriber and no date of birth', () => {
    const data = printed(
      stage({
        prescriber: undefined,
        patient: { id: 'pat-1', name: 'Ama Mensah', patientId: 'DD-0001' },
      })
    )

    // The login's name stands in for the prescriber; nothing is invented for the rest.
    expect(data.prescribedBy).toBe('Efua M.')
    expect(data.registrationNumber).toBeNull()
    expect(data.patientAge).toBeNull()
    expect(data.patientName).toBe('Ama Mensah')
  })

  it('carries the general notes', () => {
    expect(printed(stage()).notes).toBe('After food')
  })

  it('prints a prescription saved in the old one-drug shape as one drug', () => {
    const data = printed(
      stage({
        data: { medication: 'Amoxicillin 500mg', dosage: '500mg', frequency: 'TDS', duration: '5' },
      })
    )

    expect(data.drugs).toEqual([
      expect.objectContaining({ medication: 'Amoxicillin 500mg', dosage: '500mg' }),
    ])
  })
})

describe('the sheet on screen', () => {
  it('says nothing about a missing registration number: the warning belongs to no one, the paper has the blank line', () => {
    vi.mocked(useBranding).mockReturnValue(CLINIC as never)
    renderWithRouter(
      <ClinicalPrescriptionSheet
        stage={stage({ prescriber: { name: 'Dr. Efua Mensah', registrationNumber: null } })}
        open
        onOpenChange={() => {}}
      />
    )

    expect(screen.queryByText(/registration/i)).toBeNull()
  })
})

/**
 * Fix round 1 (review M2): the sheet was an unnamed dialog. `SheetContent` had no `SheetTitle` and no
 * `SheetDescription`, so a screen reader announced "dialog" and nothing else, and Radix wrote "`DialogContent`
 * requires a `DialogTitle`" and "Missing `Description`" to the console on every mount. The visible header
 * (the patient's name and the dates) stays as it is; the name and description are for assistive technology.
 */
describe('the sheet for assistive technology', () => {
  function open() {
    vi.mocked(useBranding).mockReturnValue(CLINIC as never)
    renderWithRouter(<ClinicalPrescriptionSheet stage={stage()} open onOpenChange={() => {}} />)
    return screen.getByRole('dialog')
  }

  it('is a dialog named Prescription', () => {
    expect(open()).toHaveAccessibleName('Prescription')
  })

  it('is described: what it holds and how to print it', () => {
    expect(open()).toHaveAccessibleDescription(/drugs.*print/i)
  })

  it('shows neither the name nor the description on screen: they are for a screen reader', () => {
    open()

    for (const text of ['Prescription', /drugs.*print/i]) {
      const heading = screen.getByText(text, { selector: '[class*="sr-only"]' })
      expect(heading).toBeInTheDocument()
    }
  })

  it('writes no Radix "requires a DialogTitle" or "Missing Description" line when it opens', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      open()

      const said = [...error.mock.calls, ...warn.mock.calls].map((call) => String(call[0]))
      expect(said.filter((line) => /DialogTitle|Missing `Description`/.test(line))).toEqual([])
    } finally {
      error.mockRestore()
      warn.mockRestore()
    }
  })

  it('still shows the patient and the drugs it showed', () => {
    open()

    expect(screen.getByText('Ama Mensah')).toBeInTheDocument()
    expect(screen.getByText('Amoxicillin 500mg')).toBeInTheDocument()
  })
})
