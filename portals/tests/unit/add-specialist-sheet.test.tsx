/**
 * Add specialist — what the portal login is said to give (walk problem P1-19).
 *
 * The form promised "full clinical access — patients, appointments, records, labs, payments and
 * consents". The Doctor role holds no payments, reads labs only, and cannot create patients. The
 * sentence now comes from `describeDoctorPortalAccess()` in `@denel/rbac`, whose lines
 * backend/tests/unit/rbac-config.test.ts checks against the role's real permissions, so the form
 * cannot promise more (or less) than the role gives.
 *
 * Fix batch F2a (UX-12, UX-27, UX-28) added: the temporary password can be shown and is typed twice,
 * the sheet says what to hand over, a problem is written under its box instead of in a toast, and
 * closing a filled form by Esc or the overlay asks first.
 */
import { describeDoctorPortalAccess } from '@denel/rbac'
import { checkPasswordPolicy, PASSWORD_RULE_HINT } from '@denel/utils'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AddSpecialistSheet } from '@/features/specialists/components/add-specialist-sheet'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/specialists', () => ({
  createSpecialist: vi.fn(),
  listSpecialtyOptions: vi.fn().mockResolvedValue({ success: true, data: [] }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { createSpecialist } from '@/lib/actions/specialists'

afterEach(() => vi.clearAllMocks())

const GOOD_PASSWORD = 'Kumasi-Mango-Rain-42'

describe('Add specialist — the portal login text', () => {
  it('shows the shared access text and never says payments and consents', async () => {
    renderWithRouter(<AddSpecialistSheet open onOpenChange={vi.fn()} onCreated={vi.fn()} />)

    const shown = await screen.findByText(describeDoctorPortalAccess())
    expect(shown).toBeInTheDocument()

    const wholeSheet = document.body.textContent ?? ''
    expect(wholeSheet).not.toMatch(/payments and consents/i)
    // The one place "payments" may appear is the sentence saying the doctor has none.
    expect(shown.textContent?.replace(/No payments/g, '')).not.toMatch(/payments/i)
    expect(wholeSheet.replace(/No payments/g, '')).not.toMatch(/payments/i)
  })
})

// P1-16 — the server checks the temporary password with the one rule, told the login's e-mail;
// the sheet checks exactly the text it will send (trimmed), the same way, and says so first.
describe('Add specialist — the temporary password follows the one password rule', () => {
  async function fillWithLogin(user: ReturnType<typeof userEvent.setup>, password: string) {
    renderWithRouter(<AddSpecialistSheet open onOpenChange={vi.fn()} onCreated={vi.fn()} />)
    await user.type(await screen.findByLabelText(/Full name/), 'Ama Mensah')
    await user.type(screen.getByLabelText('Email'), 'ama.mensah@clinic.test')
    // Required since OQ-6a (see the block at the end of this file).
    await user.type(screen.getByLabelText(/Commission %/), '40')
    await user.click(screen.getByLabelText('Create a portal login'))
    if (password) {
      await user.type(screen.getByLabelText('Temporary password'), password)
      await user.type(screen.getByLabelText('Confirm password'), password)
    }
  }

  it('states the rule beside the password', async () => {
    const user = userEvent.setup()
    await fillWithLogin(user, '')
    expect(screen.getByText(PASSWORD_RULE_HINT)).toBeInTheDocument()
  })

  it.each([
    ['one under 12 characters', 'Short-pass1'],
    // The spaces are trimmed off before sending, so they cannot make up the length.
    ['one that is 12 characters only with the spaces around it', '  Short-pass1  '],
    ['one with an easy word in it', 'my-clinic-phrase-77'],
    ['one containing the e-mail', 'ama.mensah-blue-river'],
  ])('sends nothing for %s, and says why under the password box in the words of the rule', async (_label, password) => {
    const user = userEvent.setup()
    await fillWithLogin(user, password)
    await user.click(screen.getByRole('button', { name: 'Create specialist' }))

    const sentence = checkPasswordPolicy(password.trim(), 'ama.mensah@clinic.test').error as string
    const box = screen.getByLabelText('Temporary password')
    expect(await screen.findByRole('alert')).toHaveTextContent(sentence)
    expect(box).toHaveAttribute('aria-invalid', 'true')
    expect(box).toHaveAccessibleDescription(new RegExp(sentence.slice(0, 30)))
    expect(box).toHaveFocus()
    // It is written on the page, not only in a toast that marks no box.
    expect(toast.error).not.toHaveBeenCalled()
    expect(createSpecialist).not.toHaveBeenCalled()
  })

  it('sends a password the rule accepts, as trimmed', async () => {
    vi.mocked(createSpecialist).mockResolvedValue({ success: true } as never)
    const user = userEvent.setup()
    await fillWithLogin(user, '  Kumasi-Mango-Rain-42  ')
    await user.click(screen.getByRole('button', { name: 'Create specialist' }))

    await waitFor(() => expect(createSpecialist).toHaveBeenCalledTimes(1))
    expect(createSpecialist).toHaveBeenCalledWith(
      expect.objectContaining({ password: 'Kumasi-Mango-Rain-42', portalAccess: true })
    )
  })
})

// UX-12 (F2a): the password an administrator types for someone else could be neither shown nor
// checked, and nothing said what to hand over.
describe('Add specialist — the password someone else will receive', () => {
  async function openLoginBlock() {
    const user = userEvent.setup()
    renderWithRouter(<AddSpecialistSheet open onOpenChange={vi.fn()} onCreated={vi.fn()} />)
    await user.type(await screen.findByLabelText(/Full name/), 'Ama Mensah')
    await user.type(screen.getByLabelText('Email'), 'ama.mensah@clinic.test')
    await user.type(screen.getByLabelText(/Commission %/), '40')
    await user.click(screen.getByLabelText('Create a portal login'))
    return user
  }

  it('can be shown, and so can its confirmation: each box has the eye', async () => {
    const user = await openLoginBlock()
    const password = screen.getByLabelText('Temporary password')
    const confirmation = screen.getByLabelText('Confirm password')
    expect(password).toHaveAttribute('type', 'password')
    expect(confirmation).toHaveAttribute('type', 'password')

    const eyes = screen.getAllByRole('button', { name: 'Show password' })
    expect(eyes).toHaveLength(2)
    await user.click(eyes[0])
    expect(password).toHaveAttribute('type', 'text')
    expect(confirmation).toHaveAttribute('type', 'password')
  })

  it('says they will choose their own, and what to hand over: where to sign in, with what', async () => {
    await openLoginBlock()
    expect(
      screen.getByText(
        'They will be asked to choose their own password the first time they sign in.',
        { exact: false }
      )
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        `Tell them to sign in at ${window.location.origin} with this email and this password.`
      )
    ).toBeInTheDocument()
  })

  it('a confirmation that is not the password sends nothing, and says so under the confirmation, never in a toast', async () => {
    const user = await openLoginBlock()
    await user.type(screen.getByLabelText('Temporary password'), GOOD_PASSWORD)
    await user.type(screen.getByLabelText('Confirm password'), `${GOOD_PASSWORD}x`)
    await user.click(screen.getByRole('button', { name: 'Create specialist' }))

    const confirmation = screen.getByLabelText('Confirm password')
    expect(await screen.findByRole('alert')).toHaveTextContent('The two passwords do not match.')
    expect(confirmation).toHaveAttribute('aria-invalid', 'true')
    expect(confirmation).toHaveFocus()
    expect(screen.getByLabelText('Temporary password')).not.toHaveAttribute('aria-invalid', 'true')
    expect(toast.error).not.toHaveBeenCalled()
    expect(createSpecialist).not.toHaveBeenCalled()
  })

  it('an empty confirmation is asked for', async () => {
    const user = await openLoginBlock()
    await user.type(screen.getByLabelText('Temporary password'), GOOD_PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Create specialist' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Type the password again to confirm it.'
    )
    expect(createSpecialist).not.toHaveBeenCalled()
  })

  it('the problem goes away as soon as the confirmation is corrected', async () => {
    const user = await openLoginBlock()
    await user.type(screen.getByLabelText('Temporary password'), GOOD_PASSWORD)
    await user.type(screen.getByLabelText('Confirm password'), 'nope')
    await user.click(screen.getByRole('button', { name: 'Create specialist' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    await user.clear(screen.getByLabelText('Confirm password'))
    await user.type(screen.getByLabelText('Confirm password'), GOOD_PASSWORD)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('Confirm password')).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('spaces around the confirmation do not make it a different password', async () => {
    vi.mocked(createSpecialist).mockResolvedValue({ success: true } as never)
    const user = await openLoginBlock()
    await user.type(screen.getByLabelText('Temporary password'), GOOD_PASSWORD)
    await user.type(screen.getByLabelText('Confirm password'), `  ${GOOD_PASSWORD} `)
    await user.click(screen.getByRole('button', { name: 'Create specialist' }))

    await waitFor(() => expect(createSpecialist).toHaveBeenCalledTimes(1))
  })

  it('without a login there is no password to type twice', async () => {
    renderWithRouter(<AddSpecialistSheet open onOpenChange={vi.fn()} onCreated={vi.fn()} />)
    await screen.findByLabelText(/Full name/)
    expect(screen.queryByLabelText('Temporary password')).toBeNull()
    expect(screen.queryByLabelText('Confirm password')).toBeNull()
  })
})

// OQ-6a (owner, 2026-10-29): a blank Commission % used to be saved as 0%, so a new doctor silently
// earned nothing. The field is required: 0 is allowed, but it has to be typed.
describe('Add specialist — the commission rate is required', () => {
  const commission = () => screen.getByLabelText(/Commission %/)
  const create = () => screen.getByRole('button', { name: 'Create specialist' })

  it('Add specialist will not save a blank commission', async () => {
    vi.mocked(createSpecialist).mockResolvedValue({ success: true } as never)
    const user = userEvent.setup()
    renderWithRouter(<AddSpecialistSheet open onOpenChange={vi.fn()} onCreated={vi.fn()} />)
    await user.type(await screen.findByLabelText(/Full name/), 'Ama Mensah')

    await user.click(create())
    expect(await screen.findByRole('alert')).toHaveTextContent(/commission/i)
    expect(createSpecialist).not.toHaveBeenCalled()

    // Spaces are not a rate either.
    await user.type(commission(), '   ')
    await user.click(create())
    expect(createSpecialist).not.toHaveBeenCalled()

    // 0 is allowed once it is typed.
    await user.clear(commission())
    await user.type(commission(), '0')
    await user.click(create())
    await waitFor(() => expect(createSpecialist).toHaveBeenCalledTimes(1))
    expect(createSpecialist).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Ama Mensah', defaultCommissionRate: 0 })
    )
  })

  it("the hint says 'the clinic's usual rate'", async () => {
    renderWithRouter(<AddSpecialistSheet open onOpenChange={vi.fn()} onCreated={vi.fn()} />)
    await screen.findByLabelText(/Full name/)

    expect(commission()).toBeRequired()
    expect(commission()).toHaveAccessibleDescription(/the clinic's usual rate/)
  })

  it('sends the rate typed', async () => {
    vi.mocked(createSpecialist).mockResolvedValue({ success: true } as never)
    const user = userEvent.setup()
    renderWithRouter(<AddSpecialistSheet open onOpenChange={vi.fn()} onCreated={vi.fn()} />)
    await user.type(await screen.findByLabelText(/Full name/), 'Ama Mensah')
    await user.type(commission(), '40')
    await user.click(create())

    await waitFor(() => expect(createSpecialist).toHaveBeenCalledTimes(1))
    expect(createSpecialist).toHaveBeenCalledWith(
      expect.objectContaining({ defaultCommissionRate: 40 })
    )
  })
})

// P1-17b: the intro set external specialists, "paid on commission", against internal ones.
describe('Add specialist — the intro', () => {
  it('says every specialist is paid commission', async () => {
    renderWithRouter(<AddSpecialistSheet open onOpenChange={vi.fn()} onCreated={vi.fn()} />)

    expect(
      await screen.findByText(/All specialists are paid commission on the services they perform\./)
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/paid on commission/i)
  })
})

// UX-28 (F2a): two boxes were unexplained.
describe('Add specialist — what the boxes mean', () => {
  it('explains Withholding % and TIN', async () => {
    renderWithRouter(<AddSpecialistSheet open onOpenChange={vi.fn()} onCreated={vi.fn()} />)
    const withholding = await screen.findByLabelText('Withholding %')
    expect(withholding).toHaveAccessibleDescription(
      'Tax the clinic holds back when it pays commission. Leave blank if unsure.'
    )
    expect(screen.getByLabelText('TIN')).toHaveAccessibleDescription(
      'Taxpayer identification number (optional).'
    )
  })
})

// UX-27 (F2a): a problem was a toast in the corner. It is written under its box now.
describe('Add specialist — a problem is written under its box', () => {
  const create = () => screen.getByRole('button', { name: 'Create specialist' })

  async function render() {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    renderWithRouter(<AddSpecialistSheet open onOpenChange={onOpenChange} onCreated={vi.fn()} />)
    await screen.findByLabelText(/Full name/)
    return { user, onOpenChange }
  }

  it('a missing name: under the name, invalid, focused, and no toast', async () => {
    const { user } = await render()
    await user.type(screen.getByLabelText(/Commission %/), '40')
    await user.click(create())

    const name = screen.getByLabelText(/Full name/)
    expect(await screen.findByRole('alert')).toHaveTextContent('Name is required.')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleDescription('Name is required.')
    expect(name).toHaveFocus()
    expect(toast.error).not.toHaveBeenCalled()
    expect(createSpecialist).not.toHaveBeenCalled()
  })

  it('a bad e-mail: under the e-mail', async () => {
    const { user } = await render()
    await user.type(screen.getByLabelText(/Full name/), 'Ama Mensah')
    await user.type(screen.getByLabelText('Email'), 'nonsense')
    await user.type(screen.getByLabelText(/Commission %/), '40')
    await user.click(create())

    expect(await screen.findByRole('alert')).toHaveTextContent('That email address looks invalid.')
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Email')).toHaveFocus()
  })

  it('a login without an e-mail: under the e-mail, which is where the person will sign in', async () => {
    const { user } = await render()
    await user.type(screen.getByLabelText(/Full name/), 'Ama Mensah')
    await user.type(screen.getByLabelText(/Commission %/), '40')
    await user.click(screen.getByLabelText('Create a portal login'))
    await user.type(screen.getByLabelText('Temporary password'), GOOD_PASSWORD)
    await user.type(screen.getByLabelText('Confirm password'), GOOD_PASSWORD)
    await user.click(create())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'An email address is required to create a login.'
    )
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Email')).toHaveFocus()
  })

  it('a rate outside 0 to 100: under the withholding box', async () => {
    const { user } = await render()
    await user.type(screen.getByLabelText(/Full name/), 'Ama Mensah')
    await user.type(screen.getByLabelText(/Commission %/), '40')
    await user.type(screen.getByLabelText('Withholding %'), '150')
    await user.click(create())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Withholding tax rate must be between 0 and 100.'
    )
    expect(screen.getByLabelText('Withholding %')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Withholding %')).toHaveFocus()
  })

  it('several problems are all written, and the keyboard goes to the first one on the page', async () => {
    const { user } = await render()
    // No name and no commission.
    await user.click(create())

    const alerts = await screen.findAllByRole('alert')
    expect(alerts.map((a) => a.textContent)).toEqual([
      'Name is required.',
      "Commission % is required: enter the clinic's usual rate, or 0.",
    ])
    expect(screen.getByLabelText(/Full name/)).toHaveFocus()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a box loses its problem as soon as it is edited', async () => {
    const { user } = await render()
    await user.click(create())
    expect(await screen.findAllByRole('alert')).toHaveLength(2)

    await user.type(screen.getByLabelText(/Full name/), 'A')
    expect(screen.getByLabelText(/Full name/)).not.toHaveAttribute('aria-invalid', 'true')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('the commission box keeps its hint beside its problem', async () => {
    const { user } = await render()
    await user.type(screen.getByLabelText(/Full name/), 'Ama Mensah')
    await user.click(create())

    const box = screen.getByLabelText(/Commission %/)
    await screen.findByRole('alert')
    expect(box).toHaveAccessibleDescription(/the clinic's usual rate.*Commission % is required/s)
  })

  it('a refusal from the server is written on the page, the sheet stays open and keeps what was typed', async () => {
    vi.mocked(createSpecialist).mockResolvedValue({
      success: false,
      error: 'That email already has a login.',
    } as never)
    const { user, onOpenChange } = await render()
    await user.type(screen.getByLabelText(/Full name/), 'Ama Mensah')
    await user.type(screen.getByLabelText(/Commission %/), '40')
    await user.click(create())

    expect(await screen.findByRole('alert')).toHaveTextContent('That email already has a login.')
    expect(toast.error).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect((screen.getByLabelText(/Full name/) as HTMLInputElement).value).toBe('Ama Mensah')
  })
})

// UX-28 (F2a): closing the sheet by Esc or a click on the overlay reset the whole form, password
// included, without a word.
describe('Add specialist — a filled form is not thrown away without asking', () => {
  async function render() {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    const onCreated = vi.fn()
    renderWithRouter(<AddSpecialistSheet open onOpenChange={onOpenChange} onCreated={onCreated} />)
    await screen.findByLabelText(/Full name/)
    return { user, onOpenChange, onCreated }
  }

  it('Esc on an untouched form just closes it', async () => {
    const { user, onOpenChange } = await render()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('Discard unsaved changes?')).toBeNull()
  })

  it('Esc on a form with something typed asks first, and closes nothing yet', async () => {
    const { user, onOpenChange } = await render()
    await user.type(screen.getByLabelText(/Full name/), 'Ama')
    await user.keyboard('{Escape}')

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('Cancel asks the same question', async () => {
    const { user, onOpenChange } = await render()
    await user.type(screen.getByLabelText(/Full name/), 'Ama')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('"Keep editing" leaves the sheet as it was', async () => {
    const { user, onOpenChange } = await render()
    await user.type(screen.getByLabelText(/Full name/), 'Ama')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Keep editing' }))

    await waitFor(() => expect(screen.queryByText('Discard unsaved changes?')).toBeNull())
    expect(onOpenChange).not.toHaveBeenCalled()
    expect((screen.getByLabelText(/Full name/) as HTMLInputElement).value).toBe('Ama')
  })

  it('"Discard" closes the sheet and clears the form', async () => {
    const { user, onOpenChange } = await render()
    await user.type(screen.getByLabelText(/Full name/), 'Ama')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Discard' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect((screen.getByLabelText(/Full name/) as HTMLInputElement).value).toBe('')
  })

  it('switching the login on counts as a change too', async () => {
    const { user, onOpenChange } = await render()
    await user.click(screen.getByLabelText('Create a portal login'))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('a form that was saved closes without a question', async () => {
    vi.mocked(createSpecialist).mockResolvedValue({ success: true } as never)
    const { user, onOpenChange, onCreated } = await render()
    await user.type(screen.getByLabelText(/Full name/), 'Ama Mensah')
    await user.type(screen.getByLabelText(/Commission %/), '40')
    await user.click(screen.getByRole('button', { name: 'Create specialist' }))

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByText('Discard unsaved changes?')).toBeNull()
  })

  it('the browser asks before the page is left only while the sheet is open with something typed', async () => {
    const ask = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    const user = userEvent.setup()
    const props = { onOpenChange: vi.fn(), onCreated: vi.fn() }
    const { rerender } = renderWithRouter(<AddSpecialistSheet open={false} {...props} />)
    expect(ask()).toBe(false)

    rerender(<AddSpecialistSheet open {...props} />)
    await user.type(await screen.findByLabelText(/Full name/), 'Ama')
    expect(ask()).toBe(true)

    // Closed from outside while the form still holds what was typed: nothing is on screen to lose.
    rerender(<AddSpecialistSheet open={false} {...props} />)
    expect(ask()).toBe(false)
  })
})
