/**
 * Add New Patient → the toast after registering (Task 8.8, E1).
 *
 * The toast said "Patient created. Welcome SMS sent." whatever happened to the text: a number the provider
 * refused, a held text, a patient with no number to text. The server now answers what happened
 * (`smsSent`, or `smsError` with a plain sentence); the sheet repeats exactly that.
 *
 * The sheet is real. Only the network, the phone box (a library with its own keyboard handling), the tag
 * picker and the photo upload are stubbed.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { installRadixPolyfills } from './_service-lines-kit'

vi.mock('react-phone-number-input', () => ({
  default: ({
    id,
    value,
    onChange,
  }: {
    id?: string
    value?: string
    onChange: (value: string) => void
  }) => <input id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />,
}))
vi.mock('react-phone-number-input/flags', () => ({ default: {} }))
vi.mock('react-phone-number-input/style.css', () => ({}))
vi.mock('@/features/patients/components/tag-picker', () => ({ TagPicker: () => null }))
vi.mock('@/lib/actions/patient-tags', () => ({ findTagBySystemKey: () => undefined }))
vi.mock('@/lib/actions/patients', () => ({ createPatient: vi.fn() }))
vi.mock('@/shared/components/ui/avatar-upload', () => ({ default: () => null }))
vi.mock('@/shared/hooks/use-insurance-companies', () => ({
  useInsuranceCompanies: () => ({ companies: [], isLoading: false }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { AddPatientSheet } from '@/features/patients/components/add-patient-sheet'
import { createPatient } from '@/lib/actions/patients'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

beforeAll(installRadixPolyfills)

afterEach(() => vi.resetAllMocks())

/**
 * Fill in the adult form and press Register Patient, with `answer` as what the server says back.
 * Returns the callback the sheet was given, so a test can see the new patient was handed on.
 */
async function register(answer: Record<string, unknown>) {
  vi.mocked(createPatient).mockResolvedValue({
    success: true,
    data: { id: 'pat-new', name: 'Ama Mensah' },
    ...answer,
  } as never)
  const onCreated = vi.fn()
  renderWithRouter(<AddPatientSheet onCreated={onCreated} />)

  fireEvent.click(screen.getByRole('button', { name: /add patient/i }))
  fireEvent.change(await screen.findByLabelText(/full name/i), { target: { value: 'Ama Mensah' } })
  fireEvent.change(screen.getByLabelText(/phone number/i), { target: { value: '+233241234567' } })
  fireEvent.change(screen.getByLabelText(/date of birth/i), { target: { value: '1990-05-15' } })
  fireEvent.click(screen.getByRole('combobox'))
  fireEvent.click(await screen.findByRole('option', { name: 'Female' }))
  fireEvent.change(screen.getByLabelText(/occupation/i), { target: { value: 'Teacher' } })
  fireEvent.change(screen.getByLabelText(/^address/i), { target: { value: '12 Palm Street' } })
  fireEvent.click(screen.getByRole('button', { name: 'Register Patient' }))

  await waitFor(() => expect(createPatient).toHaveBeenCalledTimes(1))
  return onCreated
}

/** Start over: the next registration is a fresh screen with fresh toast counts. */
function startAgain() {
  cleanup()
  vi.clearAllMocks()
}

describe('the toast after registering a patient says only what the server says (E1)', () => {
  it('three toasts: sent, warning with the sentence, plain', async () => {
    // 1. The text went out.
    const sent = await register({ smsSent: true })
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Patient created. Welcome SMS sent.')
    )
    expect(toast.warning).not.toHaveBeenCalled()
    expect(sent).toHaveBeenCalledWith('pat-new')

    // 2. The patient was registered and the text was not: the server's own sentence follows.
    startAgain()
    const refused = await register({
      smsSent: false,
      smsError: 'This patient has no phone number.',
    })
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Patient created. The welcome text was not sent: This patient has no phone number.'
      )
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(refused).toHaveBeenCalledWith('pat-new')

    // 3. An answer that says nothing about a text (an older server) promises none.
    startAgain()
    const plain = await register({})
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Patient created.'))
    expect(toast.success).not.toHaveBeenCalledWith('Patient created. Welcome SMS sent.')
    expect(toast.warning).not.toHaveBeenCalled()
    expect(plain).toHaveBeenCalledWith('pat-new')
  })
})
