/**
 * My profile (P1-04) — every signed-in person's own page: who the portal thinks they are, and
 * a password they can change themselves, by the one rule every screen uses (P1-16).
 *
 * Pins what matters to the person at the keyboard:
 *   - the page shows their name, e-mail, phone and role (a custom role by its stored name);
 *   - a new password the rule refuses never leaves the browser, and the refusal is the rule's
 *     own sentence, checked against their e-mail address too;
 *   - the change is sent with `revokeOtherSessions`, so the old password stops working
 *     everywhere, and they stay on the page with the fields cleared;
 *   - a refusal is said in words about THEIR password: nobody "gave" it to them (the forced
 *     change page for admin-set passwords keeps that wording, change-password.test.tsx).
 *
 * The block it is built from (ProfileDetails / ChangeOwnPasswordForm in `@denel/ui/blocks`) has
 * no test setup of its own; this file covers it through the page.
 */
import { checkPasswordPolicy, PASSWORD_RULE_HINT, RECOVERY_ACCOUNT_NOTE } from '@denel/utils'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: vi.fn(), changePassword: vi.fn() },
}))
// The page also lists where you are signed in (Task 4.7, profile-signed-in-devices.test.tsx).
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), delete: vi.fn() }, API_BASE_URL: '' }))

import ProfilePage from '@/features/profile/pages/index'
import { api } from '@/lib/api-client'
import { authClient } from '@/lib/auth-client'
import { type PermissionsPayload, PermissionsProvider } from '@/lib/permissions-context'

const getSession = vi.mocked(authClient.getSession)
const change = vi.mocked(authClient.changePassword)

const CURRENT = 'Old-Phrase-By-The-River-7'
const CHOSEN = 'Chosen-By-Me-Alone-2'
const CHANGED = 'Password changed. You were signed out of your other devices.'

const person = {
  id: 'u1',
  name: 'Ama Owusu',
  email: 'ama.owusu@clinic.test',
  phone: '024 123 4567',
  roleId: 'receptionist',
}

const receptionist: PermissionsPayload = {
  roleId: 'receptionist',
  roleName: 'Receptionist',
  isAdmin: false,
  scopes: ['portal'],
  accessibleModules: ['dashboard', 'patients', 'appointments'],
}

function signedInAs(user: Record<string, unknown>) {
  getSession.mockResolvedValue({ data: { user, session: { id: 's1' } }, error: null } as never)
}

function renderProfile(permissions: PermissionsPayload | null = receptionist) {
  return renderWithRouter(
    <PermissionsProvider value={permissions}>
      <Routes>
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="*" element={<div>somewhere else</div>} />
      </Routes>
    </PermissionsProvider>,
    { initialRoute: '/profile' }
  )
}

const currentField = () => screen.getByLabelText('Current password') as HTMLInputElement
const newField = () => screen.getByLabelText('New password') as HTMLInputElement
const confirmField = () => screen.getByLabelText('Confirm new password') as HTMLInputElement

/** Fills the form (an empty value leaves its field empty) and presses Change password. */
async function changeFrom(
  user: ReturnType<typeof userEvent.setup>,
  fields: { current?: string; next?: string; confirm?: string } = {}
) {
  const { current = CURRENT, next = CHOSEN } = fields
  const confirm = fields.confirm ?? next
  await screen.findByText(person.name)
  await user.clear(currentField())
  await user.clear(newField())
  await user.clear(confirmField())
  if (current) await user.type(currentField(), current)
  if (next) await user.type(newField(), next)
  if (confirm) await user.type(confirmField(), confirm)
  await user.click(screen.getByRole('button', { name: 'Change password' }))
}

beforeEach(() => {
  vi.resetAllMocks()
  signedInAs(person)
  vi.mocked(api.get).mockResolvedValue({
    success: true,
    data: { sessions: [], currentKnown: true },
  } as never)
})

describe('My profile — who you are', () => {
  it('shows name, e-mail, phone and role', async () => {
    renderProfile()

    expect(await screen.findByText('Ama Owusu')).toBeInTheDocument()
    expect(screen.getByText('ama.owusu@clinic.test')).toBeInTheDocument()
    expect(screen.getByText('024 123 4567')).toBeInTheDocument()
    expect(screen.getByText('Receptionist')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'My profile' })).toBeInTheDocument()
    // The one rule, in the one sentence every screen that sets a password shows.
    expect(screen.getByText(PASSWORD_RULE_HINT)).toBeInTheDocument()
  })

  it('names a custom role by the name stored with it, and says when there is no phone', async () => {
    signedInAs({ ...person, roleId: 'fd_lead', phone: null })
    renderProfile({ ...receptionist, roleId: 'fd_lead', roleName: 'Front-desk lead' })

    expect(await screen.findByText('Front-desk lead')).toBeInTheDocument()
    expect(screen.getByText('Not on file')).toBeInTheDocument()
  })
})

// UX-33: the "password changed" line is in the page before it says anything, so a screen reader that
// only announces CHANGES to a live region announces it (a region inserted together with its text is
// often missed).
describe('My profile — the password-changed line', () => {
  it('is there, empty, before anything is changed; the same element is filled afterwards', async () => {
    change.mockResolvedValue({ data: { token: 't' }, error: null } as never)
    const user = userEvent.setup()
    renderProfile()
    await screen.findByText(person.name)

    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('')

    await changeFrom(user)

    await waitFor(() => expect(status).toHaveTextContent(CHANGED))
    expect(screen.getByRole('status')).toBe(status)
  })

  it('is emptied again when the person starts another change', async () => {
    change.mockResolvedValue({ data: { token: 't' }, error: null } as never)
    const user = userEvent.setup()
    renderProfile()
    await changeFrom(user)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(CHANGED))

    await user.type(currentField(), 'x')

    expect(screen.getByRole('status')).toHaveTextContent('')
  })
})

// UX-14: Better Auth ends every other session on a password change and gives this browser a new one,
// so the list of devices read before the change is wrong (it still shows the other devices, and a
// "This device" row for a session that no longer exists). The page reads it again.
describe('My profile — after a password change the devices are read again', () => {
  const OLD_THIS = {
    id: 'sess-before',
    app: 'portal',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36',
    createdAt: '2026-10-29T08:00:00.000Z',
    lastActiveAt: new Date().toISOString(),
    isCurrent: true,
  }
  const OTHER = {
    ...OLD_THIS,
    id: 'sess-hr',
    app: 'hr',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
    isCurrent: false,
  }
  const NEW_THIS = { ...OLD_THIS, id: 'sess-after' }
  const answer = (sessions: unknown[]) => ({
    success: true,
    data: { sessions, currentKnown: true },
  })

  it('reads the list again, and the other devices and the stale row are gone', async () => {
    vi.mocked(api.get)
      .mockResolvedValueOnce(answer([OLD_THIS, OTHER]) as never)
      .mockResolvedValue(answer([NEW_THIS]) as never)
    change.mockResolvedValue({ data: { token: 't' }, error: null } as never)
    const user = userEvent.setup()
    renderProfile()
    const region = await screen.findByRole('region', { name: "Where you're signed in" })
    await within(region).findByText('Edge on Windows')
    expect(api.get).toHaveBeenCalledTimes(1)

    await changeFrom(user)

    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(within(region).queryByText('Edge on Windows')).toBeNull())
    expect(within(region).getAllByRole('listitem')).toHaveLength(1)
    expect(within(region).getAllByText('This device')).toHaveLength(1)
    // "Sign out my other devices" no longer offers devices that are already signed out.
    expect(screen.getByRole('button', { name: 'Sign out my other devices' })).toBeDisabled()
  })

  it('does not read it again when the change did not go through', async () => {
    vi.mocked(api.get).mockResolvedValue(answer([OLD_THIS, OTHER]) as never)
    change.mockResolvedValue({
      data: null,
      error: { status: 400, code: 'INVALID_PASSWORD', message: 'Invalid password' },
    } as never)
    const user = userEvent.setup()
    renderProfile()
    const region = await screen.findByRole('region', { name: "Where you're signed in" })
    await within(region).findByText('Edge on Windows')

    await changeFrom(user)

    await screen.findByRole('alert')
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(within(region).getByText('Edge on Windows')).toBeInTheDocument()
  })

  it("the recovery administrator's note is still above the form", async () => {
    vi.mocked(api.get).mockResolvedValue(answer([OLD_THIS]) as never)
    signedInAs({ ...person, roleId: 'admin' })
    renderProfile({
      roleId: 'admin',
      roleName: 'Administrator',
      isAdmin: true,
      scopes: ['portal', 'hr'],
      accessibleModules: [],
      recoveryAccount: true,
    })
    expect(await screen.findByRole('note')).toHaveTextContent(RECOVERY_ACCOUNT_NOTE)
  })
})

describe('My profile — changing your own password', () => {
  it('a wrong current password shows an alert', async () => {
    change.mockResolvedValue({
      data: null,
      error: { status: 400, code: 'INVALID_PASSWORD', message: 'Invalid password' },
    } as never)
    const user = userEvent.setup()
    renderProfile()

    await changeFrom(user)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Your current password is not correct.')
    // UX-25: readable error text, not the button red.
    expect(alert).toHaveClass('text-destructive-text')
    expect(alert).not.toHaveClass('text-destructive')
    // What they typed stays, to fix.
    expect(newField()).toHaveValue(CHOSEN)
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument()
  })

  it('success calls changePassword with revokeOtherSessions: true and stays on the page', async () => {
    change.mockResolvedValue({ data: { token: 't' }, error: null } as never)
    const user = userEvent.setup()
    renderProfile()

    await changeFrom(user)

    await waitFor(() => expect(change).toHaveBeenCalledTimes(1))
    expect(change).toHaveBeenCalledWith({
      currentPassword: CURRENT,
      newPassword: CHOSEN,
      revokeOtherSessions: true,
    })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(CHANGED))
    expect(screen.getByRole('heading', { name: 'My profile' })).toBeInTheDocument()
    expect(screen.queryByText('somewhere else')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    // Nothing of either password is left on the screen.
    expect(currentField()).toHaveValue('')
    expect(newField()).toHaveValue('')
    expect(confirmField()).toHaveValue('')
  })

  // The form's own guard (ChangeOwnPasswordForm). The button is disabled only once React has
  // re-rendered; a second submit that reaches the form before then, or another way, must not send
  // the change again. A test cannot press a disabled button, so it submits the form itself.
  it('sends the change once however often the form is submitted while it is on its way, and a later one again', async () => {
    let finish!: (value: unknown) => void
    change.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )
    const user = userEvent.setup()
    renderProfile()
    await screen.findByText(person.name)
    await user.type(currentField(), CURRENT)
    await user.type(newField(), CHOSEN)
    await user.type(confirmField(), CHOSEN)

    const form = currentField().closest('form') as HTMLFormElement
    fireEvent.submit(form)
    fireEvent.submit(form)
    fireEvent.submit(form)

    expect(change).toHaveBeenCalledTimes(1)

    await act(async () => {
      finish({ data: { token: 't' }, error: null })
    })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(CHANGED))
    expect(change).toHaveBeenCalledTimes(1)

    // Once the first change has finished, the next one goes out.
    change.mockResolvedValueOnce({ data: { token: 't2' }, error: null } as never)
    await changeFrom(user, { current: CHOSEN, next: 'Second-Phrase-By-The-Sea-3' })

    await waitFor(() => expect(change).toHaveBeenCalledTimes(2))
    expect(change).toHaveBeenLastCalledWith({
      currentPassword: CHOSEN,
      newPassword: 'Second-Phrase-By-The-Sea-3',
      revokeOtherSessions: true,
    })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(CHANGED))
  })

  it("a password containing the clinic's name is refused unsent", async () => {
    const user = userEvent.setup()
    renderProfile()

    await changeFrom(user, { next: 'Denel-Smile-River-42' })

    expect(await screen.findByRole('alert')).toHaveTextContent(
      checkPasswordPolicy('Denel-Smile-River-42').error as string
    )
    expect(change).not.toHaveBeenCalled()
  })

  it('checks the new password against their own e-mail address, unsent', async () => {
    const user = userEvent.setup()
    renderProfile()

    await changeFrom(user, { next: 'ama.owusu-blue-river' })

    expect(await screen.findByRole('alert')).toHaveTextContent(
      checkPasswordPolicy('ama.owusu-blue-river', person.email).error as string
    )
    expect(change).not.toHaveBeenCalled()
  })

  it('a confirmation that differs is refused unsent', async () => {
    const user = userEvent.setup()
    renderProfile()

    await changeFrom(user, { confirm: `${CHOSEN}x` })

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The two new passwords do not match.'
    )
    expect(change).not.toHaveBeenCalled()
  })

  it('asks the person to wait after too many attempts', async () => {
    change.mockResolvedValue({
      data: null,
      error: { status: 429, message: 'Too many requests' },
    } as never)
    const user = userEvent.setup()
    renderProfile()

    await changeFrom(user)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts — please wait before trying again.'
    )
  })

  it("shows any other refusal in the server's own words", async () => {
    // The server's refusal, in the shared rule's own words.
    const refusal = checkPasswordPolicy('1234567890123456').error ?? ''
    change.mockResolvedValue({ data: null, error: { status: 400, message: refusal } } as never)
    const user = userEvent.setup()
    renderProfile()

    await changeFrom(user)

    expect(await screen.findByRole('alert')).toHaveTextContent(refusal)
  })

  it("never says 'you were given'", async () => {
    change.mockResolvedValue({
      data: null,
      error: { status: 400, code: 'INVALID_PASSWORD', message: 'Invalid password' },
    } as never)
    const user = userEvent.setup()
    renderProfile()
    await screen.findByText(person.name)
    const notGiven = () => expect(document.body.textContent).not.toMatch(/you were given/i)
    notGiven()

    // No current password.
    await changeFrom(user, { current: '' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter your current password.')
    notGiven()

    // The same password again.
    await changeFrom(user, { next: CURRENT })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose a password different from your current one.'
    )
    notGiven()

    // The server's wrong-password answer.
    await changeFrom(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your current password is not correct.'
    )
    notGiven()
    expect(change).toHaveBeenCalledTimes(1)
  })
})

// Audit 2, L2-13: the seeded administrator's password is set again from the stored value every time
// the system is updated, so one changed here silently does not last. The backend says which account
// that is (`recoveryAccount` in the permissions payload); the page says so beside the password form.
describe('My profile — the recovery administrator', () => {
  const recovery: PermissionsPayload = {
    roleId: 'admin',
    roleName: 'Administrator',
    isAdmin: true,
    scopes: ['portal', 'hr'],
    accessibleModules: [],
    recoveryAccount: true,
  }

  it('says so in a note above the password form, in the words every app uses', async () => {
    signedInAs({ ...person, roleId: 'admin' })
    renderProfile(recovery)

    const note = await screen.findByRole('note')
    expect(note).toHaveTextContent(RECOVERY_ACCOUNT_NOTE)
    expect(RECOVERY_ACCOUNT_NOTE).toBe(
      'This is the recovery administrator account. Its password is reset to the stored value every time the system is updated, so a password you set here will not last. Create your own administrator account for daily use.'
    )
    // Above the form: it comes before the first password field in the page.
    expect(
      note.compareDocumentPosition(currentField()) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('is a note, not an alert: nothing is announced as an error just for opening the page', async () => {
    signedInAs({ ...person, roleId: 'admin' })
    renderProfile(recovery)
    await screen.findByRole('note')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('leaves the form as it was: the password can still be changed', async () => {
    change.mockResolvedValue({ data: { token: 't' }, error: null } as never)
    signedInAs({ ...person, roleId: 'admin' })
    const user = userEvent.setup()
    renderProfile(recovery)
    await screen.findByRole('note')

    await changeFrom(user)

    await waitFor(() => expect(change).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(CHANGED))
  })

  it.each([
    ['another account', { ...receptionist, recoveryAccount: false }],
    ['a payload from an older server', receptionist],
    ['no payload at all', null],
  ])('says nothing of the kind for %s', async (_label, permissions) => {
    renderProfile(permissions)
    await screen.findByText(person.name)
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('recovery administrator')
  })
})
