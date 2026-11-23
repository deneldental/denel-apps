/**
 * Task 8.13 (P2-26) — the Insurance Claim sheet and "Discard unsaved changes?".
 *
 * The sheet counted the patient it was LOCKED to (a preset from check-in) and the company the
 * patient's own record fills in as things the person had done, so Back on a form nobody had touched
 * asked "Discard unsaved changes?" and the browser asked "Leave site?" too. Only what the person did
 * counts: picking a patient (not a preset one), picking another company, adding treatments, notes.
 *
 * The sheet is real. The patient picker, the treatment list (they search the server) and the lookups
 * are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/patients', () => ({ getPatient: vi.fn(), updatePatient: vi.fn() }))
vi.mock('@/lib/actions/insurance-claims', () => ({ createInsuranceClaim: vi.fn() }))
vi.mock('@/shared/hooks/use-insurance-companies', () => ({
  useInsuranceCompanies: () => ({
    companies: [
      { id: 'co-1', name: 'Acme Health' },
      { id: 'co-2', name: 'Beta Cover' },
    ],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}))
vi.mock('@/features/payments/components/treatment-payment-input', () => ({
  TreatmentPaymentInput: ({
    onChange,
    onPriceResolved,
  }: {
    onChange: (items: unknown[]) => void
    onPriceResolved?: (id: string, info: { covered: boolean; clinicPrice: number }) => void
  }) => (
    <button
      type="button"
      onClick={() => {
        onChange([{ treatmentId: 'svc-1', name: 'Scaling', amount: 8000 }])
        onPriceResolved?.('svc-1', { covered: true, clinicPrice: 10000 })
      }}
    >
      Add a treatment
    </button>
  ),
}))
vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: ({
    onChange,
  }: {
    onChange: (id: string, patient: Record<string, unknown>) => void
  }) => (
    <button
      type="button"
      onClick={() => onChange('pat-9', { id: 'pat-9', name: 'Kofi Boateng', patientId: 'P-009' })}
    >
      Pick a patient
    </button>
  ),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { InsuranceClaimSheet } from '@/features/payments/components/insurance-claim-sheet'
import { createInsuranceClaim } from '@/lib/actions/insurance-claims'
import { getPatient } from '@/lib/actions/patients'
import { browserAsks } from './_browser-asks'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

beforeEach(() => {
  // The patient the claim is locked to has an insurer and an ID on record: the form fills both in.
  vi.mocked(getPatient).mockResolvedValue({
    success: true,
    data: {
      id: 'pat-1',
      name: 'Ama Mensah',
      patientId: 'P-001',
      insuranceProvider: 'co-1',
      insurancePolicyNumber: 'POL-1',
    },
  } as never)
  vi.mocked(createInsuranceClaim).mockResolvedValue({
    success: true,
    data: { claimNumber: 'CLM-1' },
  } as never)
})
afterEach(() => vi.resetAllMocks())

/** The sheet, locked to a patient (as from check-in) unless told otherwise, and open throughout. */
function mount({ preset = true }: { preset?: boolean } = {}) {
  const onBack = vi.fn()
  const onOpenChange = vi.fn()
  const onSuccess = vi.fn()
  renderWithRouter(
    <InsuranceClaimSheet
      open
      onOpenChange={onOpenChange}
      onBack={onBack}
      onSuccess={onSuccess}
      presetPatientId={preset ? 'pat-1' : undefined}
    />
  )
  return { onBack, onOpenChange, onSuccess }
}

const back = () => screen.getByRole('button', { name: /back/i })
const policyBox = () => screen.getByLabelText('Insurance ID *')
const discardQuestion = () => screen.queryByText('Discard unsaved changes?')

/** The preset patient has loaded and the form has filled in what the patient's record holds. */
async function filledFromRecord() {
  await screen.findByText('Ama Mensah')
  await waitFor(() => expect(policyBox()).toHaveValue('POL-1'))
}

describe('the Insurance Claim sheet on a preset patient that nobody has touched', () => {
  it('Back on an untouched preset form closes without asking', async () => {
    const { onBack } = mount()
    await filledFromRecord()
    expect(browserAsks()).toBe(false)

    fireEvent.click(back())

    expect(onBack).toHaveBeenCalledTimes(1)
    expect(discardQuestion()).not.toBeInTheDocument()
  })

  it('the browser does not ask about it either', async () => {
    mount()
    await filledFromRecord()

    expect(browserAsks()).toBe(false)
  })
})

describe('the Insurance Claim sheet still asks about what the person did', () => {
  it('notes typed on a preset form are work', async () => {
    const { onBack } = mount()
    await filledFromRecord()

    fireEvent.change(screen.getByLabelText('Notes (Optional)'), { target: { value: 'Ref 12' } })
    expect(browserAsks()).toBe(true)
    fireEvent.click(back())

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onBack).not.toHaveBeenCalled()
  })

  it('a treatment added to a preset form is work', async () => {
    mount()
    await filledFromRecord()

    fireEvent.click(await screen.findByRole('button', { name: 'Add a treatment' }))

    expect(browserAsks()).toBe(true)
  })

  it('another company than the one on the patient’s record is work', async () => {
    mount()
    await filledFromRecord()
    expect(browserAsks()).toBe(false)

    fireEvent.click(screen.getByRole('combobox', { name: /insurance company/i }))
    fireEvent.click(await screen.findByRole('option', { name: 'Beta Cover' }))

    expect(browserAsks()).toBe(true)
  })

  it('a patient picked from the list (not a preset one) is work', async () => {
    const { onBack } = mount({ preset: false })
    await screen.findByRole('button', { name: 'Pick a patient' })
    expect(browserAsks()).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Pick a patient' }))
    expect(browserAsks()).toBe(true)
    fireEvent.click(back())

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onBack).not.toHaveBeenCalled()
  })
})

describe('the Insurance Claim sheet once the claim is raised', () => {
  it('does not ask: the form is back to what it starts as', async () => {
    const { onSuccess } = mount()
    await filledFromRecord()
    fireEvent.click(await screen.findByRole('button', { name: 'Add a treatment' }))
    expect(browserAsks()).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Raise Claim' }))

    await waitFor(() => expect(createInsuranceClaim).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(browserAsks()).toBe(false))
  })
})
