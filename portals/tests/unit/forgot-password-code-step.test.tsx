/**
 * The portal's text-code password reset, at the step where the person waits for the code (fix batch
 * F2b, UX-34).
 *
 * The page used to say "We sent a 6-digit code to the number ending 4567" and offered only "Use a
 * different number". A number that is not on an active account (unknown, or deactivated) is sent
 * nothing, and the server cannot say so without revealing which numbers are real, so the person
 * waited with no hint and no way to ask again. Now the page says what may happen and what to do
 * (`RESET_CODE_NOTE`, shared with the HR app), and "Send the code again" makes the same request the
 * first step made; a refusal (too many requests) is shown in the server's own words.
 */
import { RESET_CODE_NOTE, RESET_CODE_RESEND_LABEL, RESET_CODE_RESENT } from '@denel/utils'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './_test-utils'

vi.mock('@/features/auth/pages/forgot-password/actions', () => ({
  requestForgotOtp: vi.fn(),
  verifyForgotOtp: vi.fn(),
  resetForgotPassword: vi.fn(),
}))

import { requestForgotOtp } from '@/features/auth/pages/forgot-password/actions'
import ForgotPasswordPage from '@/features/auth/pages/forgot-password/index'

const request = vi.mocked(requestForgotOtp)

beforeEach(() => {
  vi.resetAllMocks()
  request.mockResolvedValue({ success: true } as never)
})

/** Types a number and asks for the code: the page is then on the code step. */
async function toCodeStep(user: ReturnType<typeof userEvent.setup>) {
  renderWithRouter(<ForgotPasswordPage />, { initialRoute: '/auth/forgot-password' })
  await user.type(screen.getByLabelText('Phone number'), ' 024 123 4567 ')
  await user.click(screen.getByRole('button', { name: 'Send code' }))
  await screen.findByLabelText('Verification code')
}

describe('the code step', () => {
  it('says what may happen and what to do, never that a text was sent', async () => {
    const user = userEvent.setup()
    await toCodeStep(user)

    expect(screen.getByText(RESET_CODE_NOTE)).toBeInTheDocument()
    expect(RESET_CODE_NOTE).toBe(
      'If this number is on an active account, a code arrives within a minute. Nothing yet? Check the number, send the code again, or ask your administrator.'
    )
    expect(document.body.textContent).not.toMatch(/we sent/i)
    // The old line named the last four digits as if the text had gone to them.
    expect(document.body.textContent).not.toContain('4567.')
    expect(screen.getByRole('heading', { level: 1, name: 'Enter the code' })).toBeInTheDocument()
  })

  it('offers to send the code again, next to "Use a different number"', async () => {
    const user = userEvent.setup()
    await toCodeStep(user)

    expect(screen.getByRole('button', { name: RESET_CODE_RESEND_LABEL })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Use a different number' })).toBeInTheDocument()
  })
})

describe('Send the code again', () => {
  it('makes the same request the first step made, with the same number', async () => {
    const user = userEvent.setup()
    await toCodeStep(user)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenLastCalledWith('024 123 4567')

    await user.click(screen.getByRole('button', { name: RESET_CODE_RESEND_LABEL }))

    await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    expect(request).toHaveBeenLastCalledWith('024 123 4567')
  })

  it('says it asked, in a polite status line that is in the page before it is filled', async () => {
    const user = userEvent.setup()
    await toCodeStep(user)
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('')

    await user.click(screen.getByRole('button', { name: RESET_CODE_RESEND_LABEL }))

    await waitFor(() => expect(status).toHaveTextContent(RESET_CODE_RESENT))
    // The same line element was filled, not replaced by a new one.
    expect(screen.getByRole('status')).toBe(status)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it("shows the server's refusal as the problem (too many requests), and no 'asked' line", async () => {
    const user = userEvent.setup()
    await toCodeStep(user)
    request.mockResolvedValue({
      success: false,
      error: 'Too many code requests. Try again in 15 minutes.',
    } as never)

    await user.click(screen.getByRole('button', { name: RESET_CODE_RESEND_LABEL }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Too many code requests. Try again in 15 minutes.')
    expect(screen.getByRole('status')).toHaveTextContent('')
  })

  it('waits while it asks: the button is disabled, so one press asks once', async () => {
    const user = userEvent.setup()
    await toCodeStep(user)
    let finish!: (value: unknown) => void
    request.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )

    await user.click(screen.getByRole('button', { name: RESET_CODE_RESEND_LABEL }))
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('button', { name: RESET_CODE_RESEND_LABEL })).toBeDisabled()

    finish({ success: true })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(RESET_CODE_RESENT))
    expect(screen.getByRole('button', { name: RESET_CODE_RESEND_LABEL })).toBeEnabled()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('an old problem and an old "asked" line are cleared by the next press', async () => {
    const user = userEvent.setup()
    await toCodeStep(user)
    request.mockResolvedValueOnce({ success: false, error: 'Too many code requests.' } as never)
    await user.click(screen.getByRole('button', { name: RESET_CODE_RESEND_LABEL }))
    await screen.findByRole('alert')

    request.mockResolvedValueOnce({ success: true } as never)
    await user.click(screen.getByRole('button', { name: RESET_CODE_RESEND_LABEL }))

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(RESET_CODE_RESENT))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('the problem line is readable (UX-25)', () => {
  it('uses the error-text colour, not the button red', async () => {
    renderWithRouter(<ForgotPasswordPage />, { initialRoute: '/auth/forgot-password' })
    // The browser would stop an empty required box; submitting the form reaches the page's own check.
    fireEvent.submit(screen.getByLabelText('Phone number').closest('form') as HTMLFormElement)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Enter the phone number on your account.')
    expect(alert).toHaveClass('text-destructive-text')
    expect(alert).not.toHaveClass('text-destructive')
  })
})
