/**
 * Task 8.16 (P2-18) — the patient's own Prescriptions tab prints the patient the SERVER sent.
 *
 * The per-patient list had no patient object, so the tab invented one for every row
 * (`{ id, name: <the tab's own name>, patientId: null }`). The server now answers the real one (name,
 * printed ID, date of birth), and the age and ID on the printed paper come from it: an invented object laid
 * over it would print a prescription with no ID and no age.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
// Only the print is a spy: the drug card on the tab reads the paper's own `durationText` from the same module.
vi.mock('@/shared/utils/prescription-print', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/utils/prescription-print')>()),
  generatePrescriptionReceipt: vi.fn(),
}))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Denel Dental Clinic', phones: ['0302 000 000'], address: 'Accra' }),
}))
vi.mock('@/lib/actions/drug-frequencies', () => ({
  getDrugFrequencies: vi.fn(async () => ({ success: true, data: [] })),
}))
// The edit sheet is not what is under test.
vi.mock('@/features/patient-cases/components/add-stage-sheet', () => ({
  AddStageSheet: () => null,
}))

import { PatientPrescriptionsTab } from '@/features/patient-cases/components/patient-prescriptions-tab'
import { api } from '@/lib/api-client'
import { generatePrescriptionReceipt } from '@/shared/utils/prescription-print'

const PATIENT = '99999999-2222-4333-8444-555555555555'

const row = (over: Record<string, unknown> = {}) => ({
  id: 'stage-1',
  data: { medications: [{ medication: 'Amoxicillin 500mg', quantity: 21 }] },
  createdAt: '2026-11-09T09:05:33.000Z',
  caseId: 'case-1',
  caseNumber: 'CASE-00001',
  patient: {
    id: PATIENT,
    name: 'Ama Mensah',
    patientId: 'DD-0001',
    dateOfBirth: '2016-11-10T00:00:00.000Z',
  },
  createdByName: 'Efua M.',
  prescriber: { name: 'Dr. Efua Mensah', registrationNumber: 'MDC/12345' },
  ...over,
})

async function openAndPrint(rows: unknown[]) {
  vi.mocked(api.get).mockResolvedValue({ success: true, data: rows } as never)
  renderWithRouter(<PatientPrescriptionsTab patientId={PATIENT} patientName="Ama Mensah" />)
  fireEvent.click(await screen.findByText('CASE-00001'))
  fireEvent.click(await screen.findByRole('button', { name: /print/i }))
  await waitFor(() => expect(generatePrescriptionReceipt).toHaveBeenCalledTimes(1))
  return vi.mocked(generatePrescriptionReceipt).mock.calls[0][0]
}

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

describe('the patient’s Prescriptions tab', () => {
  it('asks for the patient’s prescription stages', async () => {
    await openAndPrint([row()])

    expect(api.get).toHaveBeenCalledWith(
      `/api/patient-cases/patient/${PATIENT}/prescription-stages`
    )
  })

  it('prints the patient the server sent: the printed ID and the age from their date of birth', async () => {
    const data = await openAndPrint([row()])

    expect(data.patientName).toBe('Ama Mensah')
    expect(data.patientId).toBe('DD-0001')
    // Born 10 Nov 2016, written 9 Nov 2026.
    expect(data.patientAge).toBe(9)
  })

  it('prints the doctor who wrote it, with their registration number', async () => {
    const data = await openAndPrint([row()])

    expect(data.prescribedBy).toBe('Dr. Efua Mensah')
    expect(data.registrationNumber).toBe('MDC/12345')
  })

  it('still names the patient from the tab when an older server sent no patient at all', async () => {
    const data = await openAndPrint([row({ patient: undefined, prescriber: undefined })])

    expect(data.patientName).toBe('Ama Mensah')
    expect(data.patientId).toBeFalsy()
    expect(data.patientAge).toBeNull()
  })
})
