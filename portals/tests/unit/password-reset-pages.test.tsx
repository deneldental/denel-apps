/**
 * The portal's two ways back in without the old password — the e-mailed link
 * (/auth/reset-password) and the text-code reset (/auth/forgot-password) — choose the new
 * password by the one rule (production walkthrough P1-16).
 *
 * Both said "at least 8 characters" while the server needs 12 and refuses easy words, so the
 * page let through a password the server then refused. Now each states the rule, checks it
 * before anything is sent, and shows the server's own sentence when the server refuses (the
 * text-code reset also checks the password against the account's e-mail, which only the
 * server knows here).
 */
import { checkPasswordPolicy, PASSWORD_RULE_HINT } from '@denel/utils'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/auth-client', () => ({ authClient: { resetPassword: vi.fn() } }))
vi.mock('@/features/auth/pages/forgot-password/actions', () => ({
  requestForgotOtp: vi.fn(),
  verifyForgotOtp: vi.fn(),
  resetForgotPassword: vi.fn(),
}))

import {
  requestForgotOtp,
  resetForgotPassword,
  verifyForgotOtp,
} from '@/features/auth/pages/forgot-password/actions'
import ForgotPasswordPage from '@/features/auth/pages/forgot-password/index'
import { resetPassword } from '@/features/auth/pages/reset-password/actions'
import ResetPasswordPage from '@/features/auth/pages/reset-password/index'
import { authClient } from '@/lib/auth-client'

const GOOD = 'Kumasi-Mango-Rain-42'
const WEAK = 'my-clinic-phrase-77'

beforeEach(() => {
  vi.resetAllMocks()
})

describe('the e-mailed reset link', () => {
  const reset = vi.mocked(authClient.resetPassword)

  it('states the one password rule', async () => {
    renderWithRouter(
      <Routes>
        <Route path="/auth/reset-password" element={<ResetPasswordPage />} />
      </Routes>,
      { initialRoute: '/auth/reset-password?token=tok-1' }
    )
    expect(await screen.findByText(PASSWORD_RULE_HINT)).toBeInTheDocument()
  })

  it.each([
    ['one under 12 characters', 'Short-pass1'],
    ['one with an easy word in it', WEAK],
  ])('refuses %s unsent, in the words of the rule', async (_label, next) => {
    expect(await resetPassword('tok-1', next, next)).toEqual({
      error: checkPasswordPolicy(next).error,
      success: false,
    })
    expect(reset).not.toHaveBeenCalled()
  })

  it('refuses two new passwords that differ, unsent', async () => {
    expect(await resetPassword('tok-1', GOOD, `${GOOD}x`)).toEqual({
      error: 'The two new passwords do not match.',
      success: false,
    })
    expect(reset).not.toHaveBeenCalled()
  })

  it("sends one the rule accepts, and passes on the server's refusal in its own words", async () => {
    // The server's refusal, in the shared rule's own words.
    const refusal = checkPasswordPolicy('ama.owusu-blue-river', 'ama.owusu@clinic.test').error ?? ''
    reset.mockResolvedValue({ data: null, error: { status: 400, message: refusal } } as never)

    expect(await resetPassword('tok-1', GOOD, GOOD)).toEqual({ error: refusal, success: false })
    expect(reset).toHaveBeenCalledWith({ newPassword: GOOD, token: 'tok-1' })
  })
})

describe('the text-code reset', () => {
  /** Walks to the new-password step: a phone number, then a code. */
  async function toNewPasswordStep(user: ReturnType<typeof userEvent.setup>) {
    vi.mocked(requestForgotOtp).mockResolvedValue({ success: true } as never)
    vi.mocked(verifyForgotOtp).mockResolvedValue({ success: true, resetToken: 'rt-1' } as never)
    renderWithRouter(<ForgotPasswordPage />, { initialRoute: '/auth/forgot-password' })
    await user.type(screen.getByLabelText('Phone number'), '024 123 4567')
    await user.click(screen.getByRole('button', { name: 'Send code' }))
    await user.type(await screen.findByLabelText('Verification code'), '123456')
    await user.click(screen.getByRole('button', { name: 'Verify code' }))
    await screen.findByLabelText('New password')
  }

  async function choose(user: ReturnType<typeof userEvent.setup>, next: string, confirm = next) {
    await user.type(screen.getByLabelText('New password'), next)
    await user.type(screen.getByLabelText('Confirm new password'), confirm)
    await user.click(screen.getByRole('button', { name: 'Update password' }))
  }

  it('states the one password rule on the new-password step', async () => {
    const user = userEvent.setup()
    await toNewPasswordStep(user)
    expect(screen.getByText(PASSWORD_RULE_HINT)).toBeInTheDocument()
  })

  it('refuses a password the rule refuses, unsent', async () => {
    const user = userEvent.setup()
    await toNewPasswordStep(user)
    await choose(user, WEAK)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      checkPasswordPolicy(WEAK).error as string
    )
    expect(resetForgotPassword).not.toHaveBeenCalled()
  })

  it('refuses two new passwords that differ, unsent', async () => {
    const user = userEvent.setup()
    await toNewPasswordStep(user)
    await choose(user, GOOD, `${GOOD}x`)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The two new passwords do not match.'
    )
    expect(resetForgotPassword).not.toHaveBeenCalled()
  })

  it("shows the server's refusal in its own words", async () => {
    // The server's refusal, in the shared rule's own words.
    const refusal = checkPasswordPolicy('ama.owusu-blue-river', 'ama.owusu@clinic.test').error ?? ''
    vi.mocked(resetForgotPassword).mockResolvedValue({ success: false, error: refusal } as never)
    const user = userEvent.setup()
    await toNewPasswordStep(user)
    await choose(user, GOOD)

    expect(await screen.findByRole('alert')).toHaveTextContent(refusal)
    expect(resetForgotPassword).toHaveBeenCalledWith('rt-1', GOOD)
  })
})
