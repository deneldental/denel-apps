/**
 * GrantLoginDialog — giving an existing specialist a portal login.
 *
 * Pins the behaviour that matters to the person at the keyboard: nothing is sent
 * until the form is valid; a refusal (usually "that email already has a login")
 * stays on screen with what they typed so they can fix it; one click is one
 * request; and a background refetch can't wipe a half-typed password.
 *
 * Fix batch F2a (UX-12, UX-27, UX-28): the temporary password can be shown and is typed twice, the
 * dialog says what to hand over, each problem is written under its box, and closing a filled form by
 * Esc or the overlay asks first.
 */
import { checkPasswordPolicy, PASSWORD_RULE_HINT } from '@denel/utils'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GrantLoginDialog } from '@/features/specialists/components/grant-login-dialog'
import type { Specialist } from '@/lib/actions/specialists'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/actions/specialists', () => ({ grantSpecialistLogin: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { grantSpecialistLogin } from '@/lib/actions/specialists'

const mockGrant = vi.mocked(grantSpecialistLogin)

const specialist = (over: Partial<Specialist> = {}): Specialist => ({
  id: 'spec-1',
  name: 'Dr Jemima Adabor',
  specialty: null,
  profileImage: null,
  contactEmail: 'jemima@clinic.test',
  contactPhone: null,
  tin: null,
  specialistType: 'external',
  userId: null,
  defaultCommissionRate: 0,
  withholdingTaxRate: 0,
  payoutMethod: null,
  payoutAccountDetails: null,
  gcalCalendarId: null,
  isActive: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
})

function setup(over: Partial<Specialist> = {}) {
  const onOpenChange = vi.fn()
  const onGranted = vi.fn()
  const utils = renderWithRouter(
    <GrantLoginDialog
      specialist={specialist(over)}
      open
      onOpenChange={onOpenChange}
      onGranted={onGranted}
    />
  )
  return { onOpenChange, onGranted, ...utils }
}

const password = () => screen.getByLabelText('Temporary password') as HTMLInputElement
const confirmation = () => screen.getByLabelText('Confirm password') as HTMLInputElement
const email = () => screen.getByLabelText('Sign-in email') as HTMLInputElement
const submit = () => screen.getByRole('button', { name: 'Grant login' })

/** A temporary password the one password rule accepts (P1-16). */
const GOOD_PASSWORD = 'Kumasi-Mango-Rain-42'

/** Type the password and its confirmation, the way a person fills the two boxes. */
async function typePassword(user: ReturnType<typeof userEvent.setup>, typed: string) {
  await user.type(password(), typed)
  await user.type(confirmation(), typed)
}

afterEach(() => vi.clearAllMocks())

describe('GrantLoginDialog', () => {
  it('says what an external specialist is about to become', async () => {
    setup({ specialistType: 'external' })
    expect(await screen.findByText(/external specialist/i)).toBeInTheDocument()
    expect(screen.getByText(/makes them an internal specialist/i)).toBeInTheDocument()
  })

  it('does not claim a type change for an internal specialist who just has no login', async () => {
    setup({ specialistType: 'internal' })
    expect(await screen.findByText(/has no login yet/i)).toBeInTheDocument()
    expect(screen.queryByText(/makes them an internal specialist/i)).not.toBeInTheDocument()
  })

  // P1-31: granting a login creates no staff record (grantDoctorLogin), so the dialog must not
  // promise an employment record for payroll and attendance, or claim to link one.
  it.each([
    'external',
    'internal',
  ] as const)('says it creates a portal login with the Doctor role and nothing about an employment record (%s)', async (specialistType) => {
    setup({ specialistType })
    const dialog = await screen.findByRole('dialog')

    expect(dialog).toHaveTextContent(/a portal login with the Doctor role/)
    expect(dialog.textContent).not.toMatch(/employment record|payroll|attendance/i)
  })

  it("pre-fills the specialist's contact email and leaves the password empty", async () => {
    setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    expect(password().value).toBe('')
    expect(confirmation().value).toBe('')
  })

  it('states the one password rule', async () => {
    setup()
    expect(await screen.findByText(PASSWORD_RULE_HINT)).toBeInTheDocument()
  })

  // The server refuses each of these with the same sentence (P1-16); the dialog says it first.
  it.each([
    ['one under 12 characters', 'Short-pass1'],
    ['one with an easy word in it', 'my-clinic-phrase-77'],
    ["one containing the sign-in email's name", 'jemima-blue-river-7'],
  ])('sends nothing for a password the rule refuses: %s', async (_label, typed) => {
    const user = userEvent.setup()
    const { onGranted } = setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))

    await typePassword(user, typed)
    await user.click(submit())

    const sentence = checkPasswordPolicy(typed, 'jemima@clinic.test').error as string
    expect(await screen.findByRole('alert')).toHaveTextContent(sentence)
    expect(password()).toHaveAttribute('aria-invalid', 'true')
    expect(password()).toHaveFocus()
    expect(mockGrant).not.toHaveBeenCalled()
    expect(onGranted).not.toHaveBeenCalled()
  })

  it('sends nothing for a malformed email, and says so under the email', async () => {
    const user = userEvent.setup()
    setup({ contactEmail: null })
    await user.type(email(), 'not-an-email')
    await typePassword(user, GOOD_PASSWORD)
    await user.click(submit())

    expect(await screen.findByRole('alert')).toHaveTextContent(/valid email/i)
    expect(email()).toHaveAttribute('aria-invalid', 'true')
    expect(email()).toHaveFocus()
    expect(mockGrant).not.toHaveBeenCalled()
  })

  it('grants the login, tells the admin, closes, and asks the page to refetch', async () => {
    const user = userEvent.setup()
    mockGrant.mockResolvedValue({ success: true })
    const { onOpenChange, onGranted } = setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))

    // Surrounding spaces in the email are trimmed; the password is sent as typed.
    await user.clear(email())
    await user.type(email(), '  jemima.adabor@clinic.test  ')
    await typePassword(user, GOOD_PASSWORD)
    await user.click(submit())

    await waitFor(() => expect(mockGrant).toHaveBeenCalledTimes(1))
    // The confirmation is checked here and never sent.
    expect(mockGrant).toHaveBeenCalledWith('spec-1', {
      email: 'jemima.adabor@clinic.test',
      password: GOOD_PASSWORD,
    })
    await waitFor(() => expect(onGranted).toHaveBeenCalledTimes(1))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Dr Jemima Adabor'))
    // It closed because it was saved, not because it was discarded: no question was asked.
    expect(screen.queryByText('Discard unsaved changes?')).toBeNull()
  })

  // The usual refusal is an email that already has a login. The admin fixes it by
  // changing the email — so the dialog must stay, show why, and keep their input.
  it('shows the server refusal, stays open, and keeps what was typed', async () => {
    const user = userEvent.setup()
    mockGrant.mockResolvedValue({ success: false, error: 'That email already has a login.' })
    const { onOpenChange, onGranted } = setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))

    await typePassword(user, GOOD_PASSWORD)
    await user.click(submit())

    expect(await screen.findByRole('alert')).toHaveTextContent('That email already has a login.')
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(onGranted).not.toHaveBeenCalled()
    expect(email().value).toBe('jemima@clinic.test')
    expect(password().value).toBe(GOOD_PASSWORD)
    expect(confirmation().value).toBe(GOOD_PASSWORD)
  })

  it('sends one request however many times submit is triggered while it is in flight', async () => {
    const user = userEvent.setup()
    let finish!: (v: { success: boolean }) => void
    mockGrant.mockReturnValue(new Promise((r) => (finish = r)))
    setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    await typePassword(user, GOOD_PASSWORD)

    fireEvent.submit(password().closest('form') as HTMLFormElement)
    fireEvent.submit(password().closest('form') as HTMLFormElement)
    fireEvent.submit(password().closest('form') as HTMLFormElement)

    expect(mockGrant).toHaveBeenCalledTimes(1)
    finish({ success: true })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
  })

  // A background refetch hands the dialog a new specialist object. Re-seeding on
  // that would blank a password the admin is halfway through typing.
  it('keeps a half-typed password when the specialist is refetched', async () => {
    const user = userEvent.setup()
    const { rerender } = setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    await user.type(password(), 'half-typed')

    rerender(
      <GrantLoginDialog
        specialist={specialist({ updatedAt: '2026-02-02T00:00:00Z' })}
        open
        onOpenChange={vi.fn()}
        onGranted={vi.fn()}
      />
    )

    // The seed runs in a microtask — flush it, or this asserts before a wipe
    // could possibly have happened and proves nothing.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(password().value).toBe('half-typed')
  })

  it('opens clean after a cancelled attempt — no password left behind', async () => {
    const user = userEvent.setup()
    const props = { specialist: specialist(), onOpenChange: vi.fn(), onGranted: vi.fn() }
    const { rerender } = renderWithRouter(<GrantLoginDialog {...props} open />)
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    await user.type(password(), 'abandoned-password')
    await user.type(confirmation(), 'abandoned-password')

    rerender(<GrantLoginDialog {...props} open={false} />)
    rerender(<GrantLoginDialog {...props} open />)

    await waitFor(() => expect(password().value).toBe(''))
    expect(confirmation().value).toBe('')
  })
})

// UX-12 (F2a): the password an administrator types for someone else could be neither shown nor
// checked, and the dialog told the administrator to "ask them to change it after the first sign-in",
// which the system forces anyway.
describe('GrantLoginDialog — the password someone else will receive', () => {
  it('can be shown, and so can its confirmation: each box has the eye', async () => {
    const user = userEvent.setup()
    setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    expect(password()).toHaveAttribute('type', 'password')
    expect(confirmation()).toHaveAttribute('type', 'password')

    const eyes = screen.getAllByRole('button', { name: 'Show password' })
    expect(eyes).toHaveLength(2)
    await user.click(eyes[1])
    expect(confirmation()).toHaveAttribute('type', 'text')
    expect(password()).toHaveAttribute('type', 'password')
  })

  it('says they will choose their own, and what to hand over; the old advice is gone', async () => {
    setup()
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(
      'They will be asked to choose their own password the first time they sign in.'
    )
    expect(dialog).toHaveTextContent(
      `Tell them to sign in at ${window.location.origin} with this email and this password.`
    )
    expect(dialog.textContent).not.toMatch(/ask them to change it/i)
  })

  it('a confirmation that is not the password sends nothing, and says so under the confirmation', async () => {
    const user = userEvent.setup()
    setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    await user.type(password(), GOOD_PASSWORD)
    await user.type(confirmation(), `${GOOD_PASSWORD}!`)
    await user.click(submit())

    expect(await screen.findByRole('alert')).toHaveTextContent('The two passwords do not match.')
    expect(confirmation()).toHaveAttribute('aria-invalid', 'true')
    expect(confirmation()).toHaveFocus()
    expect(password()).not.toHaveAttribute('aria-invalid', 'true')
    expect(mockGrant).not.toHaveBeenCalled()
  })

  it('an empty confirmation is asked for', async () => {
    const user = userEvent.setup()
    setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    await user.type(password(), GOOD_PASSWORD)
    await user.click(submit())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Type the password again to confirm it.'
    )
    expect(mockGrant).not.toHaveBeenCalled()
  })

  it('each problem is written under its own box and the keyboard goes to the first on the page', async () => {
    const user = userEvent.setup()
    setup({ contactEmail: null })
    await user.type(email(), 'not-an-email')
    await user.type(password(), 'short')
    await user.click(submit())

    const alerts = await screen.findAllByRole('alert')
    expect(alerts).toHaveLength(3) // the address, the password rule, the missing confirmation
    expect(email()).toHaveFocus()
    expect(email()).toHaveAccessibleDescription(/valid email/i)
    expect(password()).toHaveAttribute('aria-invalid', 'true')
    expect(confirmation()).toHaveAttribute('aria-invalid', 'true')
  })

  it('a box loses its problem as soon as it is edited', async () => {
    const user = userEvent.setup()
    setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    await user.type(password(), GOOD_PASSWORD)
    await user.type(confirmation(), 'x')
    await user.click(submit())
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    await user.clear(confirmation())
    await user.type(confirmation(), GOOD_PASSWORD)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

// UX-28 (F2a): closing the dialog by Esc or a click outside it dropped a filled form without a word.
describe('GrantLoginDialog — a filled form is not thrown away without asking', () => {
  it('Esc on an untouched dialog just closes it', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    await user.keyboard('{Escape}')

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('Discard unsaved changes?')).toBeNull()
  })

  it('Esc with a password typed asks first, and closes nothing yet', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    await user.type(password(), 'abc')
    await user.keyboard('{Escape}')

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('Cancel asks the same question; "Keep editing" keeps everything, "Discard" closes', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    await user.type(password(), 'abc')

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(screen.queryByText('Discard unsaved changes?')).toBeNull())
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(password().value).toBe('abc')

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('changing only the email counts as a change; the email as it was seeded does not', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = setup()
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('Discard unsaved changes?')).toBeNull()

    onOpenChange.mockClear()
    await user.type(email(), 'x')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('the browser asks before the page is left only while the dialog is open with something typed', async () => {
    const ask = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    const user = userEvent.setup()
    const props = { specialist: specialist(), onOpenChange: vi.fn(), onGranted: vi.fn() }
    const { rerender } = renderWithRouter(<GrantLoginDialog {...props} open={false} />)
    expect(ask()).toBe(false)

    rerender(<GrantLoginDialog {...props} open />)
    await waitFor(() => expect(email().value).toBe('jemima@clinic.test'))
    expect(ask()).toBe(false)
    await user.type(password(), 'abc')
    expect(ask()).toBe(true)

    rerender(<GrantLoginDialog {...props} open={false} />)
    expect(ask()).toBe(false)
  })
})
