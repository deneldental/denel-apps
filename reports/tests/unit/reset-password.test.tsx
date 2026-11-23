/**
 * Reports — choosing a new password from an e-mailed reset link (production walkthrough P1-16).
 *
 * The page asked for 8 characters while the server needs 12 and refuses easy words, and it
 * treated every answer from the server as a success: Better Auth's client returns a refusal
 * instead of throwing, so a refused password was reported as "Password reset". Now the page
 * checks the one rule first and shows the server's own sentence when it refuses.
 */
import { checkPasswordPolicy, PASSWORD_RULE_HINT } from '@denel/utils'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/auth-client', () => ({ authClient: { resetPassword: vi.fn() } }))

import { authClient } from '../../lib/auth-client'
import ResetPasswordPage from '../../src/pages/auth/reset-password/index'

const reset = vi.mocked(authClient.resetPassword)

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/auth/reset-password?token=tok-1']}>
      <Routes>
        <Route path="/auth/reset-password" element={<ResetPasswordPage />} />
      </Routes>
    </MemoryRouter>
  )
}

function submitWith(next: string, confirm = next) {
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } })
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: confirm } })
  fireEvent.click(screen.getByRole('button', { name: 'Reset password' }))
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('reports reset-password page', () => {
  it('states the one password rule', () => {
    renderPage()
    expect(screen.getByText(PASSWORD_RULE_HINT)).toBeInTheDocument()
  })

  it.each([
    ['one under 12 characters', 'Short-pass1'],
    ['one with an easy word in it', 'my-clinic-phrase-77'],
  ])('refuses %s unsent, in the words of the rule', async (_label, next) => {
    renderPage()
    submitWith(next)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      checkPasswordPolicy(next).error as string
    )
    expect(reset).not.toHaveBeenCalled()
  })

  it('refuses a confirmation that differs, unsent', async () => {
    renderPage()
    submitWith('Kumasi-Mango-Rain-42', 'Kumasi-Mango-Rain-43')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The two new passwords do not match.'
    )
    expect(reset).not.toHaveBeenCalled()
  })

  it("shows the server's refusal instead of claiming the password was reset", async () => {
    // The server's refusal, in the shared rule's own words.
    const refusal = checkPasswordPolicy('ama.owusu-blue-river', 'ama.owusu@clinic.test').error ?? ''
    reset.mockResolvedValue({ data: null, error: { status: 400, message: refusal } } as never)
    renderPage()
    submitWith('Kumasi-Mango-Rain-42')

    expect(await screen.findByRole('alert')).toHaveTextContent(refusal)
    expect(reset).toHaveBeenCalledWith({ newPassword: 'Kumasi-Mango-Rain-42', token: 'tok-1' })
    expect(screen.queryByText('Password reset')).not.toBeInTheDocument()
  })

  it('says the password was reset when the server accepts it', async () => {
    reset.mockResolvedValue({ data: { status: true }, error: null } as never)
    renderPage()
    submitWith('Kumasi-Mango-Rain-42')

    expect(await screen.findByText('Password reset')).toBeInTheDocument()
  })
})
