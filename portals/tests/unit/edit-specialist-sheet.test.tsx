/**
 * EditSpecialistSheet — the e-mail field (D17 / F48).
 *
 * A specialist with a login signs in with one address, and the specialist screens cannot change it.
 * The sheet used to offer the contact e-mail for editing anyway; saving it changed the billing
 * record and left the login alone, so an admin fixing a typo believed they had fixed the login.
 * Now the sheet shows the sign-in address as it is, read-only, and does not send an e-mail at all
 * for someone with a login; a specialist with no login keeps the editable field.
 *
 * The server's refusal of a different address is pinned in
 * backend/tests/integration/specialist-sync.test.ts.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EditSpecialistSheet } from '@/features/specialists/components/edit-specialist-sheet'
import type { Specialist } from '@/lib/actions/specialists'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/specialists', () => ({
  updateSpecialist: vi.fn(),
  listSpecialtyOptions: vi.fn(async () => []),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { updateSpecialist } from '@/lib/actions/specialists'

const update = vi.mocked(updateSpecialist)

const specialist = (over: Partial<Specialist> = {}): Specialist => ({
  id: 'spec-1',
  name: 'Dr Jemima Adabor',
  specialty: null,
  profileImage: null,
  contactEmail: 'jemima@clinic.test',
  contactPhone: '0244000111',
  tin: null,
  specialistType: 'internal',
  userId: null,
  defaultCommissionRate: 10,
  withholdingTaxRate: 5,
  payoutMethod: null,
  payoutAccountDetails: null,
  gcalCalendarId: null,
  isActive: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
})

function setup(s: Specialist) {
  const onSaved = vi.fn()
  const onOpenChange = vi.fn()
  renderWithRouter(
    <EditSpecialistSheet specialist={s} open onOpenChange={onOpenChange} onSaved={onSaved} />
  )
  return { onSaved, onOpenChange }
}

beforeEach(() => {
  vi.resetAllMocks()
  update.mockResolvedValue({ data: {}, error: null } as never)
})

describe('a specialist with a login', () => {
  const withLogin = () =>
    specialist({
      userId: 'user-1',
      contactEmail: 'old.contact@clinic.test',
      signInEmail: 'jemima.login@clinic.test',
    })

  it('shows the address they sign in with, read-only', () => {
    setup(withLogin())

    const field = screen.getByLabelText('Sign-in email') as HTMLInputElement
    expect(field.value).toBe('jemima.login@clinic.test')
    expect(field).toBeDisabled()
    expect(screen.getByText(/can't be changed from here/i)).toBeInTheDocument()
  })

  it('does not send an e-mail when saving, only the other edits', async () => {
    const user = userEvent.setup()
    const { onSaved } = setup(withLogin())

    const phone = screen.getByLabelText('Phone')
    await user.clear(phone)
    await user.type(phone, '0244999888')
    await user.click(screen.getByRole('button', { name: /save/i }))

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    const [id, payload] = update.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe('spec-1')
    expect(payload).not.toHaveProperty('contactEmail')
    expect(payload.contactPhone).toBe('0244999888')
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
  })

  it('falls back to the contact address when the response carries no sign-in address', () => {
    setup(specialist({ userId: 'user-1', contactEmail: 'only.this@clinic.test' }))

    expect((screen.getByLabelText('Sign-in email') as HTMLInputElement).value).toBe(
      'only.this@clinic.test'
    )
  })

  it('does not block saving over an old contact address that would not pass the e-mail check', async () => {
    const user = userEvent.setup()
    setup(
      specialist({ userId: 'user-1', contactEmail: 'not-an-email', signInEmail: 'ok@clinic.test' })
    )

    await user.click(screen.getByRole('button', { name: /save/i }))

    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('a specialist with no login', () => {
  it('keeps the e-mail editable and sends it, trimmed', async () => {
    const user = userEvent.setup()
    setup(specialist({ userId: null }))

    const email = screen.getByLabelText('Email') as HTMLInputElement
    expect(email).toBeEnabled()
    await user.clear(email)
    await user.type(email, '  new.address@clinic.test  ')
    await user.click(screen.getByRole('button', { name: /save/i }))

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    const [, payload] = update.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload.contactEmail).toBe('new.address@clinic.test')
  })

  it('still rejects an address that is not an e-mail, before sending anything', async () => {
    const user = userEvent.setup()
    setup(specialist({ userId: null }))

    const email = screen.getByLabelText('Email')
    await user.clear(email)
    await user.type(email, 'nonsense')
    await user.click(screen.getByRole('button', { name: /save/i }))

    // Written under the box, not in a toast that marks nothing (UX-27).
    expect(await screen.findByRole('alert')).toHaveTextContent('That email address looks invalid.')
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(email).toHaveFocus()
    expect(toast.error).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })
})

// The same rule as Add specialist (OQ-6a, fix round 1 of Task 4.6): an emptied Commission % used to
// be saved as 0%, so the doctor silently earned nothing. The box starts with the stored rate, so only
// someone who empties it meets the rule; 0 is allowed once it is typed.
describe('the commission rate', () => {
  const REQUIRED = "Commission % is required: enter the clinic's usual rate, or 0."
  const commission = () => screen.getByLabelText(/Commission %/) as HTMLInputElement
  const save = () => screen.getByRole('button', { name: /save/i })

  it('Edit specialist will not save a blank commission', async () => {
    const user = userEvent.setup()
    setup(specialist({ defaultCommissionRate: 40 }))

    await user.clear(commission())
    await user.click(save())
    expect(await screen.findByRole('alert')).toHaveTextContent(REQUIRED)
    expect(commission()).toHaveAttribute('aria-invalid', 'true')
    expect(commission()).toHaveFocus()
    expect(toast.error).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()

    // Spaces are not a rate either.
    await user.type(commission(), '   ')
    await user.click(save())
    expect(update).not.toHaveBeenCalled()

    // 0 is allowed once it is typed.
    await user.clear(commission())
    await user.type(commission(), '0')
    await user.click(save())
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update).toHaveBeenCalledWith(
      'spec-1',
      expect.objectContaining({ defaultCommissionRate: 0 })
    )
  })

  it('saves an unchanged specialist without retyping the rate', async () => {
    const user = userEvent.setup()
    const { onSaved } = setup(specialist({ defaultCommissionRate: 40 }))
    expect(commission().value).toBe('40')

    // An edit that has nothing to do with the rate.
    const phone = screen.getByLabelText('Phone')
    await user.clear(phone)
    await user.type(phone, '0244999888')
    await user.click(save())

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update).toHaveBeenCalledWith(
      'spec-1',
      expect.objectContaining({ defaultCommissionRate: 40, contactPhone: '0244999888' })
    )
    expect(toast.error).not.toHaveBeenCalled()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
  })

  it('keeps a stored 0% as a typed 0, so it saves untouched', async () => {
    const user = userEvent.setup()
    setup(specialist({ defaultCommissionRate: 0 }))
    expect(commission().value).toBe('0')

    await user.click(save())

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update).toHaveBeenCalledWith(
      'spec-1',
      expect.objectContaining({ defaultCommissionRate: 0 })
    )
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("is marked required, with Add specialist's hint", () => {
    setup(specialist())

    expect(commission()).toBeRequired()
    expect(commission()).toHaveAccessibleDescription(
      "Enter the clinic's usual rate (0 to 100). A service can set a different rate for this specialist. With 0, they earn commission only on services that set a rate."
    )
  })
})

// UX-27 / UX-28 (fix batch F2a): a problem is written under its box; two boxes were unexplained.
describe('a problem is written under its box', () => {
  const save = () => screen.getByRole('button', { name: /save/i })

  it('a rate outside 0 to 100 is written under the withholding box, which is marked and focused', async () => {
    const user = userEvent.setup()
    setup(specialist())

    const withholding = screen.getByLabelText('Withholding %')
    await user.clear(withholding)
    await user.type(withholding, '150')
    await user.click(save())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Withholding tax rate must be between 0 and 100.'
    )
    expect(withholding).toHaveAttribute('aria-invalid', 'true')
    expect(withholding).toHaveFocus()
    expect(toast.error).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('a missing name is written under the name, and the first problem on the page gets the keyboard', async () => {
    const user = userEvent.setup()
    setup(specialist())

    await user.clear(screen.getByLabelText(/Full name/))
    await user.clear(screen.getByLabelText(/Commission %/))
    await user.click(save())

    const alerts = await screen.findAllByRole('alert')
    expect(alerts.map((a) => a.textContent)).toEqual([
      'Name is required.',
      "Commission % is required: enter the clinic's usual rate, or 0.",
    ])
    expect(screen.getByLabelText(/Full name/)).toHaveFocus()
  })

  it('a box loses its problem as soon as it is edited', async () => {
    const user = userEvent.setup()
    setup(specialist())

    await user.clear(screen.getByLabelText(/Full name/))
    await user.click(save())
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    await user.type(screen.getByLabelText(/Full name/), 'Dr A')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText(/Full name/)).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('a refusal from the server is written on the page, and the sheet stays as it was', async () => {
    update.mockResolvedValue({ data: null, error: 'Could not save the specialist.' } as never)
    const user = userEvent.setup()
    const { onSaved, onOpenChange } = setup(specialist())

    await user.click(save())

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save the specialist.')
    expect(toast.error).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})

describe('what the boxes mean', () => {
  it('explains Withholding % and TIN, in the words Add specialist uses', () => {
    setup(specialist())
    expect(screen.getByLabelText('Withholding %')).toHaveAccessibleDescription(
      'Tax the clinic holds back when it pays commission. Leave blank if unsure.'
    )
    expect(screen.getByLabelText('TIN')).toHaveAccessibleDescription(
      'Taxpayer identification number (optional).'
    )
  })
})

/**
 * Task 8.16 (P2-18): the doctor's registration number. A pharmacy does not accept a prescription with no
 * registration number on it, and the system had nowhere to keep one. It is typed here by an administrator
 * (the doctor has no Specialists menu) and printed on that doctor's prescriptions.
 */
describe('the registration number', () => {
  const box = () => screen.getByLabelText('Registration number') as HTMLInputElement
  const save = () => screen.getByRole('button', { name: /save/i })

  it('shows and saves the Registration number', async () => {
    const user = userEvent.setup()
    const { onSaved } = setup(specialist({ registrationNumber: 'MDC/12345' }))

    // The stored number is in the box.
    expect(box().value).toBe('MDC/12345')

    // A new one, with spaces round it, is saved trimmed.
    await user.clear(box())
    await user.type(box(), '  MDC/67890  ')
    await user.click(save())

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update).toHaveBeenCalledWith(
      'spec-1',
      expect.objectContaining({ registrationNumber: 'MDC/67890' })
    )
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
  })

  it('says what the number is for, and that it may be left empty', () => {
    setup(specialist())

    expect(box()).toHaveAccessibleDescription(
      "Printed on this doctor's prescriptions. Leave empty if not yet known."
    )
  })

  it('starts empty for a doctor with no number yet, and saves an empty box as null so the number is cleared', async () => {
    const user = userEvent.setup()
    setup(specialist({ registrationNumber: null }))
    expect(box().value).toBe('')

    await user.click(save())
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1]).toHaveProperty('registrationNumber', null)
  })

  it('an emptied box clears a stored number (null, never an empty text)', async () => {
    const user = userEvent.setup()
    setup(specialist({ registrationNumber: 'MDC/12345' }))

    await user.clear(box())
    await user.click(save())

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0][1]).toHaveProperty('registrationNumber', null)
  })

  it('saves an unrelated edit with the number the doctor already had', async () => {
    const user = userEvent.setup()
    setup(specialist({ registrationNumber: 'MDC/12345' }))

    const phone = screen.getByLabelText('Phone')
    await user.clear(phone)
    await user.type(phone, '0244999888')
    await user.click(save())

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update).toHaveBeenCalledWith(
      'spec-1',
      expect.objectContaining({ contactPhone: '0244999888', registrationNumber: 'MDC/12345' })
    )
  })

  it('holds no more than the 60 characters the server accepts', () => {
    setup(specialist())

    expect(box()).toHaveAttribute('maxlength', '60')
  })
})
