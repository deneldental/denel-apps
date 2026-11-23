/**
 * My profile in the HR app (P1-04): what the page tells the person after asking app-kit to change
 * their own password. The HR app has no DOM tests, so the page only wires this function to
 * `useAuth().changePassword` and the shared form; everything it decides is pinned here, in Node.
 *
 * Own mode matters: app-kit words a wrong current password as "Your current password is not
 * correct." only when asked for `mode: 'own'`; the default (forced) speaks of a password "you
 * were given", which nobody gave a person changing their own.
 */
import type { AuthContextValue } from '@denel/app-kit'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { changeOwnPassword } from '@/features/profile/change-own-password'

const CURRENT = 'Old-Phrase-By-The-River-7'
const NEXT = 'Chosen-By-Me-Alone-2'

const changePassword = vi.fn<AuthContextValue['changePassword']>()

beforeEach(() => {
  changePassword.mockReset()
})

describe('changeOwnPassword', () => {
  it('answers ok when app-kit changed the password', async () => {
    changePassword.mockResolvedValue({ success: true })

    expect(await changeOwnPassword(changePassword, CURRENT, NEXT)).toEqual({ ok: true })
  })

  it("asks app-kit for exactly this change, in own mode (never the forced change's words)", async () => {
    changePassword.mockResolvedValue({ success: true })

    await changeOwnPassword(changePassword, CURRENT, NEXT)

    expect(changePassword).toHaveBeenCalledTimes(1)
    expect(changePassword).toHaveBeenCalledWith(CURRENT, NEXT, { mode: 'own' })
  })

  it("passes on app-kit's refusal in its own words", async () => {
    changePassword.mockResolvedValue({
      success: false,
      error: 'Your current password is not correct.',
    })

    expect(await changeOwnPassword(changePassword, CURRENT, NEXT)).toEqual({
      ok: false,
      error: 'Your current password is not correct.',
    })
  })

  it.each([
    ['no error at all', undefined],
    ['an empty error', ''],
  ])('says it could not change the password when a refusal comes with %s', async (_label, error) => {
    changePassword.mockResolvedValue({ success: false, error })

    expect(await changeOwnPassword(changePassword, CURRENT, NEXT)).toEqual({
      ok: false,
      error: 'We could not change your password. Please try again.',
    })
  })

  it('points at the connection when the call itself fails', async () => {
    changePassword.mockRejectedValue(new TypeError('Failed to fetch'))

    expect(await changeOwnPassword(changePassword, CURRENT, NEXT)).toEqual({
      ok: false,
      error: 'We could not change your password — check your connection and try again.',
    })
  })

  it('points at the connection when the call throws before it is sent', async () => {
    changePassword.mockImplementation(() => {
      throw new Error('no client')
    })

    expect(await changeOwnPassword(changePassword, CURRENT, NEXT)).toEqual({
      ok: false,
      error: 'We could not change your password — check your connection and try again.',
    })
  })
})
