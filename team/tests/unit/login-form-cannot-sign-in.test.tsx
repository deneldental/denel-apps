/**
 * Team app sign-in: a number that cannot sign in is told one sentence (fix batch F2b, UX-34).
 *
 * The backend answers a number that is unknown, deactivated or not set up with one sentence,
 * "We can't sign you in with this number. Please contact your administrator." (batch S2:
 * `CANNOT_SIGN_IN` in backend/src/routes/staff-auth.ts, `enabled: false`). The screen shows the
 * server's text. Its own fallback, for an answer that carries no text, says the same: it used to say
 * "This phone number isn't set up for staff sign-in." (and, on resend, "…is no longer set up"), a
 * different story told to someone whose number is simply theirs.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const startLogin = vi.fn()
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ startLogin, verifyOtp: vi.fn(), completeTrustedLogin: vi.fn() }),
}))
vi.mock('@/lib/branding', () => ({ useBranding: () => ({}) }))

import { LoginForm } from '@/components/auth/login-form'

const SENTENCE = "We can't sign you in with this number. Please contact your administrator."

function submitNumber() {
  render(
    <MemoryRouter>
      <LoginForm />
    </MemoryRouter>
  )
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '024 123 4567' } })
  fireEvent.submit(screen.getByLabelText('Phone number').closest('form') as HTMLFormElement)
}

beforeEach(() => {
  startLogin.mockReset()
})

describe('a number that cannot sign in', () => {
  it("shows the server's own words, whatever they are, not the fallback", async () => {
    const FROM_SERVER =
      'This number was switched off on 12 October. Please contact your administrator.'
    startLogin.mockResolvedValue({ ok: false, enabled: false, error: FROM_SERVER })
    submitNumber()

    expect(await screen.findByText(FROM_SERVER)).toBeInTheDocument()
    expect(screen.queryByText(SENTENCE)).toBeNull()
  })

  it('and the same sentence when the answer carries no text of its own', async () => {
    startLogin.mockResolvedValue({ ok: false, enabled: false })
    submitNumber()

    expect(await screen.findByText(SENTENCE)).toBeInTheDocument()
    await waitFor(() => expect(startLogin).toHaveBeenCalledTimes(1))
    expect(document.body.textContent).not.toMatch(/isn.t set up|not recognised|no longer set up/i)
  })

  it('the problem is announced, so a screen reader hears it', async () => {
    startLogin.mockResolvedValue({ ok: false, enabled: false, error: SENTENCE })
    submitNumber()

    expect(await screen.findByRole('alert')).toHaveTextContent(SENTENCE)
  })
})

describe('no screen of the Team app carries the old sentences', () => {
  const read = (relative: string) => readFileSync(resolve(__dirname, '../../src', relative), 'utf8')

  it.each(['components/auth/login-form.tsx', 'lib/auth.tsx'])('%s', (file) => {
    const source = read(file)
    expect(source).not.toMatch(/isn.t set up for staff sign-in/)
    expect(source).not.toMatch(/no longer set up for sign-in/)
    expect(source).not.toMatch(/not recognised/)
  })

  it('the resend path falls back to the same sentence', () => {
    const source = read('components/auth/login-form.tsx')
    expect(source.split('CANNOT_SIGN_IN_WITH_NUMBER').length - 1).toBeGreaterThanOrEqual(3)
  })

  it('and it is the sentence the server sends (so the two cannot drift apart)', () => {
    const backend = readFileSync(
      resolve(__dirname, '../../../backend/src/routes/staff-auth.ts'),
      'utf8'
    )
    expect(backend).toContain(SENTENCE)
    expect(read('components/auth/sign-in-copy.ts')).toContain(SENTENCE)
  })
})
