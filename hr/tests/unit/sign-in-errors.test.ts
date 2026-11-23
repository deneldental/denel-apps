/**
 * The HR sign-in tells a refused person the same thing the portal does (fix batch F2b, UX-9).
 *
 * The mapping lives in `@denel/app-kit` (`signInErrorMessage`, used by `createAuth().signIn`, so HR,
 * reports and any future app share it; its own tests are packages/app-kit/tests/sign-in-error.test.ts).
 * The portal keeps a copy of the rules next to its sign-in because it also checks portal access
 * (portals/src/features/auth/pages/login/actions.ts). This package depends on both app-kit and the
 * clinic's wording (`@denel/rbac`), so it is where the two are held together:
 *   - the deactivated sentence app-kit falls back to is the one the clinic's wording holds;
 *   - the portal's sign-in says the three other sentences in the same words.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  SIGN_IN_RATE_LIMITED_MESSAGE,
  SIGN_IN_REFUSED_MESSAGE,
  SIGN_IN_SERVICE_ERROR_MESSAGE,
  signInErrorMessage,
} from '@denel/app-kit'
import { SUSPENDED_SIGN_IN_MESSAGE } from '@denel/rbac'
import { describe, expect, it } from 'vitest'
import { withoutComments } from './_source'

describe('the deactivated sentence', () => {
  it('app-kit’s fallback is the sentence the clinic’s wording holds (the server sends the same one)', () => {
    expect(signInErrorMessage({ status: 403, code: 'BANNED_USER' })).toBe(SUSPENDED_SIGN_IN_MESSAGE)
  })

  it('a deactivated account is told the server’s sentence when it sends one', () => {
    expect(
      signInErrorMessage({ status: 403, code: 'BANNED_USER', message: SUSPENDED_SIGN_IN_MESSAGE })
    ).toBe(SUSPENDED_SIGN_IN_MESSAGE)
  })
})

describe('the portal says the other three the same way', () => {
  // The portal's code, comments taken out (T1 / 6-6): a sentence in a comment is not the sentence said.
  const portal = withoutComments(
    readFileSync(
      resolve(__dirname, '../../../portals/src/features/auth/pages/login/actions.ts'),
      'utf8'
    )
  )

  it.each([
    ['too many attempts', SIGN_IN_RATE_LIMITED_MESSAGE],
    ['a failed service', SIGN_IN_SERVICE_ERROR_MESSAGE],
    ['a refusal', SIGN_IN_REFUSED_MESSAGE],
  ])('%s', (_label, sentence) => {
    expect(portal).toContain(sentence)
  })
})
