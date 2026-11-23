/**
 * createAuth — the shared email + password auth glue (HR app).
 *
 * F20 / D8: a person whose password an administrator set must choose their own before
 * anything else. This pins the HR side of that — the session carries the flag,
 * `RequireAuth` sends a flagged person to the change-password route (and lets that one
 * route through, so it cannot loop), and `changePassword` replaces the password, ends
 * the other sessions, and clears the flag by re-reading the session.
 *
 * The backend's refusal of every other call is pinned in
 * backend/tests/integration/must-change-password.test.ts; this package has no way to
 * prove it from here and does not try.
 */
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const client = {
  getSession: vi.fn(),
  signIn: { email: vi.fn() },
  signOut: vi.fn(),
  changePassword: vi.fn(),
}
vi.mock('better-auth/react', () => ({ createAuthClient: () => client }))
vi.mock('better-auth/client/plugins', () => ({
  adminClient: () => ({}),
  inferAdditionalFields: () => ({}),
}))

import { createAuth } from '../src/auth/create-auth'

const user = (over: Record<string, unknown> = {}) => ({
  id: 'u1',
  name: 'Dr Ama',
  email: 'ama@clinic.test',
  roleId: 'hr_admin',
  ...over,
})

function makeAuth(config: { changePasswordPath?: string } = {}) {
  return createAuth({
    baseURL: 'http://api.test',
    appId: 'hr',
    cacheKey: `test_user_${Math.random()}`,
    ...config,
  })
}

/** Renders `route` with the auth tree: a guarded app, the change-password route, login. */
function mount(
  auth: ReturnType<typeof makeAuth>,
  route: string,
  changePath = '/auth/change-password'
) {
  const { AuthProvider, RequireAuth, useAuth } = auth
  function ChangeScreen() {
    const { user: me, changePassword } = useAuth()
    return (
      <div>
        <p>change-password screen</p>
        <p data-testid="flag">{String(me?.mustChangePassword)}</p>
        <button type="button" onClick={() => void changePassword('given', 'chosen-by-me-alone')}>
          submit
        </button>
      </div>
    )
  }
  return render(
    <MemoryRouter initialEntries={[route]}>
      <AuthProvider>
        <Routes>
          <Route
            path="/dashboard"
            element={
              <RequireAuth>
                <p>dashboard</p>
              </RequireAuth>
            }
          />
          <Route
            path={changePath}
            element={
              <RequireAuth>
                <ChangeScreen />
              </RequireAuth>
            }
          />
          <Route path="/auth/login" element={<p>login screen</p>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
})

describe('RequireAuth', () => {
  it('sends a person whose password an administrator set to the change-password route', async () => {
    client.getSession.mockResolvedValue({ data: { user: user({ mustChangePassword: true }) } })
    mount(makeAuth(), '/dashboard')

    expect(await screen.findByText('change-password screen')).toBeInTheDocument()
    expect(screen.queryByText('dashboard')).not.toBeInTheDocument()
  })

  it('lets that one route through for a flagged person, so it cannot loop', async () => {
    client.getSession.mockResolvedValue({ data: { user: user({ mustChangePassword: true }) } })
    mount(makeAuth(), '/auth/change-password')

    expect(await screen.findByText('change-password screen')).toBeInTheDocument()
    expect(screen.getByTestId('flag')).toHaveTextContent('true')
  })

  it('lets an unflagged person through', async () => {
    client.getSession.mockResolvedValue({ data: { user: user({ mustChangePassword: false }) } })
    mount(makeAuth(), '/dashboard')

    expect(await screen.findByText('dashboard')).toBeInTheDocument()
  })

  it('still sends a signed-out visitor to sign-in', async () => {
    client.getSession.mockResolvedValue({ data: null })
    mount(makeAuth(), '/dashboard')

    expect(await screen.findByText('login screen')).toBeInTheDocument()
  })

  it('honours a different change-password path', async () => {
    client.getSession.mockResolvedValue({ data: { user: user({ mustChangePassword: true }) } })
    mount(makeAuth({ changePasswordPath: '/account/password' }), '/dashboard', '/account/password')

    expect(await screen.findByText('change-password screen')).toBeInTheDocument()
  })
})

describe('changePassword', () => {
  it('replaces the password, ends other sessions, and clears the flag by re-reading the session', async () => {
    client.getSession
      .mockResolvedValueOnce({ data: { user: user({ mustChangePassword: true }) } })
      .mockResolvedValue({ data: { user: user({ mustChangePassword: false }) } })
    client.changePassword.mockResolvedValue({ data: {}, error: null })
    mount(makeAuth(), '/auth/change-password')

    expect(await screen.findByTestId('flag')).toHaveTextContent('true')
    screen.getByRole('button', { name: 'submit' }).click()

    await waitFor(() => expect(screen.getByTestId('flag')).toHaveTextContent('false'))
    expect(client.changePassword).toHaveBeenCalledWith({
      currentPassword: 'given',
      newPassword: 'chosen-by-me-alone',
      revokeOtherSessions: true,
    })
  })

  /** Calls `changePassword` with `args` once the session is in, and returns what it answered. */
  async function changeWithWrongCurrent(...args: [string, string, { mode?: 'forced' | 'own' }?]) {
    client.getSession.mockResolvedValue({ data: { user: user({ mustChangePassword: true }) } })
    client.changePassword.mockResolvedValue({
      data: null,
      error: { status: 400, code: 'INVALID_PASSWORD', message: 'Invalid password' },
    })
    const auth = makeAuth()
    let result: { success: boolean; error?: string } | undefined
    function Probe() {
      const { changePassword, user: me } = auth.useAuth()
      return (
        <button
          type="button"
          disabled={!me}
          onClick={async () => {
            result = await changePassword(...args)
          }}
        >
          go
        </button>
      )
    }
    render(
      <MemoryRouter>
        <auth.AuthProvider>
          <Probe />
        </auth.AuthProvider>
      </MemoryRouter>
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'go' })).toBeEnabled())
    const calls = client.getSession.mock.calls.length
    screen.getByRole('button', { name: 'go' }).click()

    await waitFor(() => expect(result).toBeDefined())
    // A refused change leaves the session as it was: nothing to re-read.
    expect(client.getSession.mock.calls.length).toBe(calls)
    return result
  }

  it('reports a wrong current password without refreshing the session', async () => {
    expect(await changeWithWrongCurrent('wrong', 'chosen-by-me-alone')).toEqual({
      success: false,
      error: 'The password you were given is not correct.',
    })
  })

  // My profile (P1-04): nobody "gave" this person the password they are replacing.
  it("changePassword in own mode says 'Your current password is not correct.'", async () => {
    expect(await changeWithWrongCurrent('wrong', 'chosen-by-me-alone', { mode: 'own' })).toEqual({
      success: false,
      error: 'Your current password is not correct.',
    })
    expect(client.changePassword).toHaveBeenCalledWith({
      currentPassword: 'wrong',
      newPassword: 'chosen-by-me-alone',
      revokeOtherSessions: true,
    })
  })
})

// Task 4.8, fix round 1: deactivating a staff record or a specialist, or offboarding someone,
// suspends their login, and Better Auth refuses the sign-in with 403 BANNED_USER and the sentence
// the backend gives it (`admin({ bannedUserMessage })`). The HR sign-in screen shows what signIn
// answers, so the person reads that sentence — not "Invalid credentials".
describe('signIn', () => {
  it('a suspended account is answered with the server’s sentence for it', async () => {
    const SENTENCE = 'Your account has been deactivated. Please contact your administrator.'
    client.getSession.mockResolvedValue({ data: null })
    client.signIn.email.mockResolvedValue({
      data: null,
      error: { status: 403, code: 'BANNED_USER', message: SENTENCE },
    })
    const auth = makeAuth()
    let result: { success: boolean; error?: string } | undefined
    function Probe() {
      const { signIn } = auth.useAuth()
      return (
        <button
          type="button"
          onClick={async () => {
            result = await signIn('ama@clinic.test', 'Correct-Horse-Battery-93')
          }}
        >
          go
        </button>
      )
    }
    render(
      <MemoryRouter>
        <auth.AuthProvider>
          <Probe />
        </auth.AuthProvider>
      </MemoryRouter>
    )
    screen.getByRole('button', { name: 'go' }).click()

    await waitFor(() => expect(result).toEqual({ success: false, error: SENTENCE }))
  })
})

// UX-9: what signIn answers for every way a sign-in can go wrong, in sentences a person can act on.
// A server outage used to read "Invalid credentials" (or whatever the body held), and a request
// that never arrived threw out of signIn altogether.
describe('signIn — the sentence for each failure', () => {
  async function signInWith(answer: 'throw' | Record<string, unknown>) {
    client.getSession.mockResolvedValue({ data: null })
    if (answer === 'throw') client.signIn.email.mockRejectedValue(new TypeError('Failed to fetch'))
    else client.signIn.email.mockResolvedValue(answer)
    const auth = makeAuth()
    let result: { success: boolean; error?: string } | undefined
    function Probe() {
      const { signIn } = auth.useAuth()
      return (
        <button
          type="button"
          onClick={async () => {
            result = await signIn('ama@clinic.test', 'Correct-Horse-Battery-93')
          }}
        >
          go
        </button>
      )
    }
    render(
      <MemoryRouter>
        <auth.AuthProvider>
          <Probe />
        </auth.AuthProvider>
      </MemoryRouter>
    )
    screen.getByRole('button', { name: 'go' }).click()
    await waitFor(() => expect(result).toBeDefined())
    return result
  }

  const SERVICE = 'Authentication service error. Please try again shortly.'

  it.each([
    ['503 with no body', { status: 503, statusText: 'Unavailable' }],
    ['500 with an empty message', { status: 500, message: '' }],
  ])('a server failure (%s) is a service error, not "Invalid credentials"', async (_label, error) => {
    expect(await signInWith({ data: null, error })).toEqual({ success: false, error: SERVICE })
  })

  it('a request that never arrives (the network is down) is a service error, and does not throw', async () => {
    expect(await signInWith('throw')).toEqual({ success: false, error: SERVICE })
  })

  it('a service that answers with no person is a service error, not a sentence about a "user"', async () => {
    expect(await signInWith({ data: {}, error: null })).toEqual({ success: false, error: SERVICE })
  })

  it('a wrong password says so, in our words, whatever the server wrote', async () => {
    expect(
      await signInWith({
        data: null,
        error: { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Wrong thing, mate' },
      })
    ).toEqual({ success: false, error: 'Invalid email or password.' })
  })

  it('too many attempts asks the person to wait', async () => {
    expect(await signInWith({ data: null, error: { status: 429 } })).toEqual({
      success: false,
      error: 'Too many sign-in attempts. Please wait a few minutes before trying again.',
    })
  })
})
