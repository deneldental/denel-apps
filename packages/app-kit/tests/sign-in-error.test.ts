/**
 * What a refused sign-in says (UX-9): the one mapping from Better Auth's error to a sentence a
 * person can act on, shared by every app built on `createAuth` (HR today, reports and any future
 * app tomorrow). The portal keeps its own copy of the same rules (portals/tests/unit/
 * login-actions.test.ts), so the two read alike.
 *
 * Before, the HR sign-in showed `error.message || 'Invalid credentials'`: a server outage with an
 * empty body read "Invalid credentials", and a person was told their password was wrong while the
 * service was down. Now only a real refusal says the email or password is wrong.
 */
import { describe, expect, it } from 'vitest'
import {
  SIGN_IN_RATE_LIMITED_MESSAGE,
  SIGN_IN_REFUSED_MESSAGE,
  SIGN_IN_SERVICE_ERROR_MESSAGE,
  signInErrorMessage,
} from '../src/auth/sign-in-error'

describe('signInErrorMessage', () => {
  it('the three sentences are the ones the portal shows', () => {
    expect(SIGN_IN_REFUSED_MESSAGE).toBe('Invalid email or password.')
    expect(SIGN_IN_SERVICE_ERROR_MESSAGE).toBe(
      'Authentication service error. Please try again shortly.'
    )
    expect(SIGN_IN_RATE_LIMITED_MESSAGE).toBe(
      'Too many sign-in attempts. Please wait a few minutes before trying again.'
    )
  })

  it.each([
    [500, 'a server failure'],
    [502, 'a bad gateway'],
    [503, 'an unavailable service'],
    [504, 'a gateway timeout'],
  ])('a %s (%s) is a service error, never "invalid email or password"', (status) => {
    expect(signInErrorMessage({ status, message: 'Internal Server Error' })).toBe(
      SIGN_IN_SERVICE_ERROR_MESSAGE
    )
    // Even with an empty body, which is what an outage often sends.
    expect(signInErrorMessage({ status })).toBe(SIGN_IN_SERVICE_ERROR_MESSAGE)
    expect(signInErrorMessage({ status, code: 'BANNED_USER' })).toBe(SIGN_IN_SERVICE_ERROR_MESSAGE)
  })

  it('too many attempts keeps its own sentence', () => {
    expect(signInErrorMessage({ status: 429, message: 'Too many requests' })).toBe(
      SIGN_IN_RATE_LIMITED_MESSAGE
    )
  })

  it('a real refusal says the email or password is wrong, whatever words the server used', () => {
    expect(
      signInErrorMessage({
        status: 401,
        code: 'INVALID_EMAIL_OR_PASSWORD',
        message: 'Invalid email or password',
      })
    ).toBe(SIGN_IN_REFUSED_MESSAGE)
    expect(signInErrorMessage({ status: 401, message: 'Whatever the server said' })).toBe(
      SIGN_IN_REFUSED_MESSAGE
    )
    expect(signInErrorMessage({ status: 400 })).toBe(SIGN_IN_REFUSED_MESSAGE)
  })

  it('a deactivated account is told so, in the server’s own sentence', () => {
    const SENTENCE = 'Your account has been deactivated. Please contact your administrator.'
    expect(signInErrorMessage({ status: 403, code: 'BANNED_USER', message: SENTENCE })).toBe(
      SENTENCE
    )
  })

  it('a deactivated account whose refusal came with no words still gets the clinic’s sentence', () => {
    expect(signInErrorMessage({ status: 403, code: 'BANNED_USER' })).toBe(
      'Your account has been deactivated. Please contact your administrator.'
    )
    expect(signInErrorMessage({ status: 403, code: 'BANNED_USER', message: '   ' })).toBe(
      'Your account has been deactivated. Please contact your administrator.'
    )
  })

  it.each([
    ['an origin refusal', { status: 403, code: 'INVALID_ORIGIN', message: 'Invalid origin' }],
    ['a CSRF refusal', { status: 403, message: 'CSRF token mismatch' }],
    ['a 403 with no code', { status: 403 }],
    [
      'the banned code on a status that is not 403',
      { status: 401, code: 'BANNED_USER', message: 'x' },
    ],
  ])('%s stays generic: nothing of the server’s text is shown', (_label, error) => {
    expect(signInErrorMessage(error)).toBe(SIGN_IN_REFUSED_MESSAGE)
  })

  it('an error with nothing in it is a refusal, not a crash', () => {
    expect(signInErrorMessage({})).toBe(SIGN_IN_REFUSED_MESSAGE)
    expect(signInErrorMessage(null)).toBe(SIGN_IN_REFUSED_MESSAGE)
    expect(signInErrorMessage(undefined)).toBe(SIGN_IN_REFUSED_MESSAGE)
  })
})
