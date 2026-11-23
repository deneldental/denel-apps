/**
 * The eye on every password box says whether the password is showing (fix batch F2a, UX-36).
 *
 * `PasswordInput` (in `@denel/ui`, and the portal's own import path for it) has a button that shows
 * and hides what was typed. Its label used to change between "Show password" and "Hide password",
 * and the button never said which state it was in. It is a toggle button now, as the WAI-ARIA
 * pattern has it: the NAME stays "Show password" and `aria-pressed` is true while the password
 * shows (a name that changed as well would be read out as "Hide password, pressed").
 * Every caller keeps working (the box is still labelled by its own label, the ref still reaches
 * the input, a disabled box still disables the eye).
 */
import { PasswordInput as SharedPasswordInput } from '@denel/ui/password-input'
import { fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { describe, expect, it } from 'vitest'
import { PasswordInput } from '@/shared/components/ui/password-input'

const eye = () => screen.getByRole('button', { name: /show password|hide password/i })

describe('PasswordInput — the show / hide button', () => {
  it('starts hidden: not pressed, labelled "Show password", and the box is a password box', () => {
    render(
      <>
        <label htmlFor="pw">Password</label>
        <PasswordInput id="pw" />
      </>
    )
    expect(eye()).toHaveAttribute('aria-pressed', 'false')
    expect(eye()).toHaveAccessibleName('Show password')
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password')
  })

  it('pressing it shows the password, and says so with aria-pressed; its name stays the same', () => {
    render(
      <>
        <label htmlFor="pw">Password</label>
        <PasswordInput id="pw" defaultValue="Kumasi-Mango-Rain-42" />
      </>
    )
    fireEvent.click(eye())

    expect(eye()).toHaveAttribute('aria-pressed', 'true')
    expect(eye()).toHaveAccessibleName('Show password')
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text')

    fireEvent.click(eye())
    expect(eye()).toHaveAttribute('aria-pressed', 'false')
    expect(eye()).toHaveAccessibleName('Show password')
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password')
  })

  it('is a button that never submits the form it sits in', () => {
    render(<PasswordInput aria-label="Password" />)
    expect(eye()).toHaveAttribute('type', 'button')
  })

  it('a disabled box disables the eye too', () => {
    render(<PasswordInput aria-label="Password" disabled />)
    expect(eye()).toBeDisabled()
  })

  it('still hands its ref to the input, and keeps the props it is given', () => {
    const ref = createRef<HTMLInputElement>()
    render(
      <PasswordInput ref={ref} aria-label="Password" autoComplete="new-password" aria-invalid />
    )
    expect(ref.current).toBe(screen.getByLabelText('Password'))
    expect(ref.current).toHaveAttribute('autocomplete', 'new-password')
    expect(ref.current).toHaveAttribute('aria-invalid', 'true')
  })
})

describe('the portal has one PasswordInput, not its own copy', () => {
  it('its import path is the shared component', () => {
    expect(PasswordInput).toBe(SharedPasswordInput)
  })
})
