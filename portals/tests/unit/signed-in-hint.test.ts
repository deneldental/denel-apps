/**
 * The browser's own memory of "someone has signed in to the portal here" (the first-visit wait, 2026-12-11).
 *
 * A visitor who has never signed in on this browser used to wait about two seconds, on a status screen,
 * for the server to say "no session" before the sign-in page appeared. The browser can answer that
 * itself: if nobody ever signed in here (or they signed out), there is no session to look for.
 *
 * The answer is a HINT and never a credential. It is read from storage with no network, it names no one,
 * and the server still decides every request. So it must be safe to be wrong in both directions (the
 * route guard and the sign-in page recover, see `signed-out-fast-path.test.tsx`), and it must never claim
 * "nobody has signed in here" when the browser simply cannot remember: a storage that refuses to read, or
 * one that reads but refuses to write (it would say "no" after every sign-in), answers "cannot tell" and
 * the guard asks the server, as it always did.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  forgetSignedIn,
  hasSignedInHere,
  rememberSignedIn,
  SKIPPED_SESSION_CHECK,
  skippedSessionCheckOf,
} from '@/features/auth/signed-in-hint'

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('hasSignedInHere', () => {
  it('says no on a browser where nobody has signed in', () => {
    expect(hasSignedInHere()).toBe(false)
  })

  it('says yes once someone has signed in, and no again after they sign out', () => {
    rememberSignedIn()
    expect(hasSignedInHere()).toBe(true)

    forgetSignedIn()
    expect(hasSignedInHere()).toBe(false)
  })

  it('survives a reload: it lives in storage, not in memory', () => {
    rememberSignedIn()
    // A new page load reads the same storage; nothing else is kept between loads.
    expect(window.localStorage.length).toBe(1)
    expect(hasSignedInHere()).toBe(true)
  })

  it('reads only its own "yes": any other stored value is not one', () => {
    const [key] = (() => {
      rememberSignedIn()
      return [window.localStorage.key(0) as string]
    })()
    window.localStorage.setItem(key, '0')
    expect(hasSignedInHere()).toBe(false)
    window.localStorage.setItem(key, 'true')
    expect(hasSignedInHere()).toBe(false)
  })

  it('cannot tell when the browser refuses to read storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    expect(hasSignedInHere()).toBeNull()
  })

  it('cannot tell when storage reads but refuses to remember: "no" would be wrong after every sign-in', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    expect(hasSignedInHere()).toBeNull()
  })

  it('cannot tell when storage accepts a write and then does not keep it: "no" would loop a signed-in person', () => {
    // A browser mode that swallows writes without an error. The sign-in page would remember a session, the
    // guard would read "nobody has signed in here", and the two would send the person round for ever.
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {})
    expect(hasSignedInHere()).toBeNull()
  })

  it('still says yes when a sign-in was remembered, even if storage would now refuse a write', () => {
    rememberSignedIn()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    expect(hasSignedInHere()).toBe(true)
  })

  it('leaves nothing behind from checking that storage can remember', () => {
    expect(hasSignedInHere()).toBe(false)
    expect(window.localStorage.length).toBe(0)
  })
})

describe('remembering and forgetting never throw', () => {
  it('when storage refuses writes', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    expect(() => rememberSignedIn()).not.toThrow()
  })

  it('when storage refuses removal', () => {
    rememberSignedIn()
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    expect(() => forgetSignedIn()).not.toThrow()
  })
})

describe('skippedSessionCheckOf', () => {
  it('reads the router state the fast path puts on its redirect, and where the visitor was headed', () => {
    expect(
      skippedSessionCheckOf({ [SKIPPED_SESSION_CHECK]: true, from: '/patients?tab=active' })
    ).toEqual({
      from: '/patients?tab=active',
    })
  })

  it('has no destination when the state names none', () => {
    expect(skippedSessionCheckOf({ [SKIPPED_SESSION_CHECK]: true })).toEqual({ from: null })
  })

  it.each([
    ['no state at all', null],
    ['undefined', undefined],
    ['a string', 'skippedSessionCheck'],
    ['an object without the flag', { from: '/patients' }],
    ['a flag that is not exactly true', { [SKIPPED_SESSION_CHECK]: 'yes', from: '/patients' }],
  ])('is not a skipped check for %s', (_label, state) => {
    expect(skippedSessionCheckOf(state)).toBeNull()
  })

  it.each([
    ['an address on another site', 'https://evil.example/steal'],
    ['a protocol-relative address', '//evil.example/steal'],
    ['a script address', 'javascript:alert(1)'],
    ['text that is not a path', 'patients'],
    ['a non-string', 42],
  ])('never offers %s as where to go', (_label, from) => {
    expect(skippedSessionCheckOf({ [SKIPPED_SESSION_CHECK]: true, from })).toEqual({ from: null })
  })
})
