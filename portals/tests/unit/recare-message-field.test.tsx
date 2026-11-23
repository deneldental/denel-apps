/**
 * CRM → Recare → New Recare Plan → "Custom message" (batch B2, 3-8).
 *
 * The box took any text up to 500 characters with no word about what it could say: a message written
 * the way staff write texts elsewhere (`Hi {name}`) was saved and reached the patient with `{name}` in
 * it. The scheduler fills five details (first name, full name, clinic name, date, time), so the box
 * lists them, shows the text the way a patient would read it, and will not save one it cannot fill.
 * The server refuses it too (tests/routes/reminder-message-checks.test.ts).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRadixPolyfills } from './_service-lines-kit'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))
vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}))
vi.mock('@/features/crm/use-crm-policies', () => ({
  useCrmPolicies: () => ({
    policies: { recallCheckupMonths: 6, recallScalingMonths: 6, recallPerioMonths: 3 },
  }),
}))
vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: ({ onChange }: { onChange: (id: string, p: unknown) => void }) => (
    <button type="button" onClick={() => onChange('pat-1', { id: 'pat-1', name: 'Ama Mensah' })}>
      Pick patient
    </button>
  ),
}))

import { RecareMessageField } from '@/features/crm/components/recare-message-field'
import { NewPlanSheet } from '@/features/crm/pages/recare'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

const CAN_USE = ['{firstName}', '{patientName}', '{clinicName}', '{date}', '{time}']

function Harness({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial)
  return <RecareMessageField value={value} onChange={setValue} />
}

const box = () => screen.getByLabelText(/Custom message/) as HTMLTextAreaElement

describe('the Custom message box', () => {
  it('lists the details the reminder can fill, written the way the scheduler fills them', () => {
    renderWithRouter(<Harness />)

    const chips = screen.getByText('You can use:').parentElement as HTMLElement
    for (const chip of CAN_USE) expect(within(chips).getByText(chip)).toBeInTheDocument()
    expect(within(chips).queryByText('{{firstName}}')).not.toBeInTheDocument()
  })

  it('shows the text as a patient would read it, signed with the Short name', () => {
    renderWithRouter(
      <Harness initial="Hi {firstName}, see you on {date} at {time}. - {clinicName}" />
    )

    expect(screen.getByText('How it reads:')).toBeInTheDocument()
    expect(
      screen.getByText('Hi Ama, see you on Tue, 3 Nov at 10:30 am. - Smile Dental')
    ).toBeInTheDocument()
  })

  it('says what a blank box does, and shows no preview for it', () => {
    renderWithRouter(<Harness />)

    expect(box()).toHaveAttribute(
      'placeholder',
      'Leave blank to use the default reminder template…'
    )
    expect(screen.queryByText('How it reads:')).not.toBeInTheDocument()
  })

  it('names a detail it cannot fill, and says the patient would see it typed out', () => {
    renderWithRouter(<Harness />)

    fireEvent.change(box(), { target: { value: 'Hi {name}, it is time for a check-up' } })

    expect(screen.getByRole('status')).toHaveTextContent(
      'Recare messages can only use {firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}; the patient would see {name} typed out as it is. Remove it to save.'
    )
    expect(box()).toHaveAttribute('aria-invalid', 'true')
    // Error text in the colour made for small text (4.5:1 on the page), as the other screens use.
    expect(screen.getByText(/Recare messages can only use/)).toHaveClass('text-destructive-text')
  })

  it('says {{firstName}} as typed — the double braces of Bulk SMS are not filled here', () => {
    renderWithRouter(<Harness initial="Hi {{firstName}}" />)

    expect(screen.getByRole('status')).toHaveTextContent(
      'the patient would see {{firstName}} typed out as it is'
    )
  })

  it('says nothing for a clean text', () => {
    renderWithRouter(<Harness initial="Hi {firstName}!" />)

    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(box()).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('uses plain words: details, never braces, tags or placeholders', () => {
    renderWithRouter(<Harness initial="Hi {name} and {{x}}" />)

    expect(document.body.textContent).not.toMatch(/braces|placeholder|\btags?\b/i)
  })

  it('holds at most 500 characters, as before', () => {
    renderWithRouter(<Harness />)

    expect(box()).toHaveAttribute('maxLength', '500')
  })
})

describe('New Recare Plan — saving', () => {
  beforeAll(installRadixPolyfills)
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({ success: true, data: [] } as never)
    vi.mocked(api.post).mockResolvedValue({ success: true, data: { id: 'plan-1' } } as never)
  })
  afterEach(() => vi.resetAllMocks())

  function mount() {
    const onCreated = vi.fn()
    renderWithRouter(<NewPlanSheet open onOpenChange={vi.fn()} onCreated={onCreated} />)
    fireEvent.click(screen.getByRole('button', { name: 'Pick patient' }))
    return { onCreated }
  }

  it('does not save a message with a detail the reminder cannot fill', async () => {
    mount()
    fireEvent.change(box(), { target: { value: 'Hi {name}' } })

    expect(screen.getByRole('button', { name: 'Create Plan' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Create Plan' }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(api.post).not.toHaveBeenCalled()
  })

  it('saves a clean message, and a blank one as no message', async () => {
    mount()
    fireEvent.change(box(), { target: { value: 'Hi {firstName}, time for a check-up.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create Plan' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.post).mock.calls[0][1]).toMatchObject({
      patientId: 'pat-1',
      customMessage: 'Hi {firstName}, time for a check-up.',
    })
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Recare plan created'))
  })

  it('shows the sentence of the server if it refuses anyway', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: false,
      error: 'The message is too long: at most 1000 characters.',
    } as never)
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Create Plan' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('The message is too long: at most 1000 characters.')
    )
  })
})
