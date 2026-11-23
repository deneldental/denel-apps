/**
 * Where a person is signed in, in words — the staff page's Sessions tab (HR app, P1-25) and My
 * profile's "Where you're signed in" (portal and HR app, Task 4.7) share them, so they are pinned
 * once, here, in Node.
 *
 * The first half is what a row says (moved here from the HR app unchanged; the HR app re-exports
 * them and keeps its own tests). The second half is what "Sign out my other devices" offers, asks
 * first and says afterwards — every decision the shared `SignedInDevices` block shows, so a block
 * edited to offer more than the server will do has to bypass these functions.
 */
import { describe, expect, it } from 'vitest'
import {
  appLabel,
  describeDevice,
  describeLastActive,
  describeSignedIn,
  deviceCount,
  LAST_ACTIVE_NOTE,
  listLimitNote,
  type OwnSession,
  type OwnSessionList,
  otherSessions,
  ownSessionsForDisplay,
  readOwnSessions,
  readSignOutOthers,
  SESSION_LIST_LIMIT,
  signOutOthersConfirmation,
  signOutOthersControl,
  signOutOthersMessage,
  signsInToTeamApp,
} from './session-display'

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const CHROME_ANDROID =
  'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
const EDGE_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0'

// ── What a row says ─────────────────────────────────────────────────────────────

describe('describeDevice', () => {
  it('Chrome on Windows', () => {
    expect(describeDevice(CHROME_WINDOWS)).toEqual({
      label: 'Chrome on Windows',
      mobile: false,
      known: true,
    })
  })

  it('Safari on iPhone (not "Mac", although the agent says "Mac OS X")', () => {
    expect(describeDevice(SAFARI_IPHONE)).toEqual({
      label: 'Safari on iPhone',
      mobile: true,
      known: true,
    })
  })

  it('an empty or missing agent says it was not recorded', () => {
    for (const ua of ['', '   ', null, undefined]) {
      expect(describeDevice(ua), String(ua)).toEqual({
        label: 'Device not recorded',
        mobile: false,
        known: false,
      })
    }
  })

  it('names Edge as Edge, and an Android phone as one', () => {
    expect(describeDevice(EDGE_WINDOWS).label).toBe('Edge on Windows')
    expect(describeDevice(CHROME_ANDROID)).toEqual({
      label: 'Chrome on Android phone',
      mobile: true,
      known: true,
    })
  })

  it('an agent it cannot read is an unknown device, never raw text', () => {
    expect(describeDevice('curl/8.4.0')).toEqual({
      label: 'Unknown device',
      mobile: false,
      known: false,
    })
  })
})

describe('the app label', () => {
  it('names each app in plain words, and an old session as app not recorded', () => {
    expect(appLabel('portal')).toBe('Portal')
    expect(appLabel('hr')).toBe('HR app')
    expect(appLabel('pwa')).toBe('Team app')
    expect(appLabel('reports')).toBe('Reports')
    expect(appLabel('patient')).toBe('Patient app')
    expect(appLabel(null)).toBe('App not recorded')
    expect(appLabel(undefined)).toBe('App not recorded')
    expect(appLabel('something-new' as never)).toBe('App not recorded')
  })

  it('a name every object inherits is not an app either (always a string)', () => {
    expect(appLabel('constructor' as never)).toBe('App not recorded')
    expect(appLabel('toString' as never)).toBe('App not recorded')
  })
})

describe('last active and signed in, in clinic time', () => {
  const now = new Date('2026-10-29T15:00:00Z') // Accra is UTC+0

  it('today, yesterday, a few days ago, then the date', () => {
    expect(describeLastActive('2026-10-29T00:05:00Z', now)).toBe('Last active today')
    expect(describeLastActive('2026-10-28T23:59:00Z', now)).toBe('Last active yesterday')
    expect(describeLastActive('2026-10-26T10:00:00Z', now)).toBe('Last active 3 days ago')
    expect(describeLastActive('2026-10-12T10:00:00Z', now)).toBe('Last active on 12 Oct 2026')
  })

  it('a missing or broken time says so', () => {
    expect(describeLastActive(null, now)).toBe('Last active: not recorded')
    expect(describeLastActive('not a date', now)).toBe('Last active: not recorded')
  })

  it('the note under the list says it can be up to a day behind', () => {
    expect(LAST_ACTIVE_NOTE).toBe('“Last active” can be up to a day behind.')
  })

  it('signed in: the date and time in clinic time, or that it was not recorded', () => {
    expect(describeSignedIn('2026-10-29T08:00:00Z')).toBe('Signed in 29 Oct 2026, 08:00')
    expect(describeSignedIn(null)).toBe('Sign-in time not recorded')
    expect(describeSignedIn('not a date')).toBe('Sign-in time not recorded')
  })
})

describe('the list limit', () => {
  it('the server lists at most 200, and the note says so only when 200 came back', () => {
    expect(SESSION_LIST_LIMIT).toBe(200)
    // "sign-ins": the rows are sign-ins, and one computer with several kiosk unlocks has several.
    expect(listLimitNote(200)).toBe('Showing the 200 most recent sign-ins.')
    expect(listLimitNote(199)).toBeNull()
    expect(listLimitNote(0)).toBeNull()
  })
})

// ── My profile: your own devices ────────────────────────────────────────────────

const session = (over: Partial<OwnSession> = {}): OwnSession => ({
  id: 'sess-portal-0000000000000001',
  app: 'portal',
  userAgent: CHROME_WINDOWS,
  createdAt: '2026-10-29T08:00:00.000Z',
  lastActiveAt: '2026-10-29T09:30:00.000Z',
  isCurrent: false,
  ...over,
})

const THIS_ONE = session({ id: 'sess-this-0000000000000001', isCurrent: true })
const HR_EDGE = session({ id: 'sess-hr-00000000000000001', app: 'hr', userAgent: EDGE_WINDOWS })
const TEAM_IPHONE = session({
  id: 'sess-team-0000000000000001',
  app: 'pwa',
  userAgent: SAFARI_IPHONE,
})
const OLD_ONE = session({ id: 'sess-old-00000000000000001', app: null, userAgent: null })

const list = (sessions: OwnSession[], currentKnown = true): OwnSessionList => ({
  sessions,
  currentKnown,
})

describe('reading GET /api/profile/sessions', () => {
  it('keeps the list and whether this device could be told', () => {
    const read = readOwnSessions({
      success: true,
      data: { sessions: [THIS_ONE, HR_EDGE], currentKnown: true },
    })
    expect(read).toEqual(list([THIS_ONE, HR_EDGE]))
  })

  it('builds each row field by field: nothing else the server sent is kept', () => {
    const read = readOwnSessions({
      success: true,
      data: {
        sessions: [
          {
            ...HR_EDGE,
            ipAddress: '41.66.10.20',
            expiresAt: '2026-11-05T09:30:00.000Z',
            token: 'never-shown-token',
          },
        ],
        currentKnown: true,
      },
    })
    expect(read?.sessions).toEqual([HR_EDGE])
    expect(JSON.stringify(read)).not.toMatch(/never-shown-token|41\.66/)
  })

  it('an app it does not know is "not recorded"; a row without an id is left out', () => {
    const read = readOwnSessions({
      success: true,
      data: {
        sessions: [{ ...HR_EDGE, app: 'not-an-app' }, { ...HR_EDGE, id: '' }, null, 'junk'],
        currentKnown: true,
      },
    })
    expect(read?.sessions).toEqual([{ ...HR_EDGE, app: null }])
  })

  it('this device is known only when the server says so in so many words', () => {
    expect(readOwnSessions({ success: true, data: { sessions: [] } })?.currentKnown).toBe(false)
    expect(
      readOwnSessions({ success: true, data: { sessions: [], currentKnown: 'yes' } })?.currentKnown
    ).toBe(false)
  })

  it('no list when the answer is a failure or not a list', () => {
    for (const res of [
      { success: false, error: 'Request failed (500)' },
      { success: true },
      { success: true, data: { sessions: 'nope' } },
      { success: true, data: null },
      null,
      undefined,
    ]) {
      expect(readOwnSessions(res), JSON.stringify(res)).toBeNull()
    }
  })
})

describe('which rows are the others, and in what order they show', () => {
  it('the others are every session but this one', () => {
    expect(otherSessions([HR_EDGE, THIS_ONE, TEAM_IPHONE])).toEqual([HR_EDGE, TEAM_IPHONE])
  })

  it('this device first, then the rest as the server ordered them', () => {
    expect(ownSessionsForDisplay([HR_EDGE, THIS_ONE, TEAM_IPHONE])).toEqual([
      THIS_ONE,
      HR_EDGE,
      TEAM_IPHONE,
    ])
  })
})

describe('the "Sign out my other devices" button', () => {
  const control = (f: Partial<Parameters<typeof signOutOthersControl>[0]>) =>
    signOutOthersControl({ list: null, failed: false, pending: false, ...f })

  it('can be pressed when there is another device and this one is known', () => {
    expect(control({ list: list([THIS_ONE, HR_EDGE]) })).toEqual({
      disabled: false,
      reason: null,
    })
  })

  it('only this device: disabled, and it says so', () => {
    for (const sessions of [[THIS_ONE], []]) {
      expect(control({ list: list(sessions) })).toEqual({
        disabled: true,
        reason: 'You are only signed in on this device.',
      })
    }
  })

  it('this device could not be told: disabled, and it says to reload — even with other devices', () => {
    expect(control({ list: list([HR_EDGE, TEAM_IPHONE], false) })).toEqual({
      disabled: true,
      reason:
        'We could not tell which one is this device, so nothing can be signed out. Reload the page.',
    })
  })

  it('while the list loads, and when it failed: disabled, with the reason', () => {
    expect(control({ list: null })).toEqual({
      disabled: true,
      reason: 'The list is still loading.',
    })
    expect(control({ list: null, failed: true })).toEqual({
      disabled: true,
      reason: 'Nothing can be signed out until the list loads.',
    })
  })

  it('while a sign-out is on its way: disabled (a second press sends nothing)', () => {
    expect(control({ list: list([THIS_ONE, HR_EDGE]), pending: true })).toEqual({
      disabled: true,
      reason: null,
    })
  })
})

describe('the confirmation', () => {
  it('says how many, names each by device and app, and that this one stays signed in', () => {
    const c = signOutOthersConfirmation({
      sessions: [THIS_ONE, HR_EDGE, OLD_ONE],
      usesTeamApp: false,
    })
    expect(c).toEqual({
      title: 'Sign out your other devices?',
      description:
        'This signs you out on 2 other devices: Edge on Windows (HR app) and Device not recorded (App not recorded). You stay signed in here.',
      confirmLabel: 'Sign out other devices',
      tone: 'destructive',
    })
  })

  it('one other device: singular', () => {
    expect(
      signOutOthersConfirmation({ sessions: [THIS_ONE, HR_EDGE], usesTeamApp: false }).description
    ).toBe(
      'This signs you out on 1 other device: Edge on Windows (HR app). You stay signed in here.'
    )
  })

  it('a Team-app session among them: a phone will ask for a new text code, and a lost one needs its SIM blocked', () => {
    const c = signOutOthersConfirmation({
      sessions: [THIS_ONE, TEAM_IPHONE],
      usesTeamApp: false,
    })
    expect(c.description).toBe(
      'This signs you out on 1 other device: Safari on iPhone (Team app). You stay signed in here. A phone will ask for a new text code the next time it signs in. If a phone was lost, ask your administrator to block its SIM too, because it can still receive your text codes.'
    )
  })

  it('a role that uses the Team app hears about phones even with no Team-app session in the list', () => {
    const c = signOutOthersConfirmation({ sessions: [THIS_ONE, HR_EDGE], usesTeamApp: true })
    expect(c.description).toContain(
      'A phone will ask for a new text code the next time it signs in.'
    )
    expect(c.description).toMatch(/block its SIM/)
  })

  it('no Team-app session and a role without it: no word about phones, text codes or SIMs', () => {
    const c = signOutOthersConfirmation({
      sessions: [THIS_ONE, HR_EDGE, OLD_ONE],
      usesTeamApp: false,
    })
    expect(c.description).not.toMatch(/phone|text code|SIM/)
  })

  it('this device is never among the ones named', () => {
    const c = signOutOthersConfirmation({
      sessions: [session({ id: 'this', isCurrent: true, app: 'pwa', userAgent: SAFARI_IPHONE })],
      usesTeamApp: false,
    })
    expect(c.description).not.toContain('Safari on iPhone')
    expect(c.description).not.toMatch(/phone|SIM/)
  })

  // UX-20: a "device" is a device and an app. One computer with three kiosk unlocks is ONE device
  // signed in three times, not three devices.
  it('the same device and app more than once is one device, named once, with how many sign-ins', () => {
    const c = signOutOthersConfirmation({
      sessions: [
        THIS_ONE,
        session({ id: 'k1' }),
        session({ id: 'k2' }),
        session({ id: 'k3' }),
        HR_EDGE,
      ],
      usesTeamApp: false,
    })
    expect(c.description).toBe(
      'This signs you out on 2 other devices: Chrome on Windows (Portal, 3 sign-ins) and Edge on Windows (HR app). You stay signed in here.'
    )
  })

  it('names at most four, then says how many more', () => {
    const c = signOutOthersConfirmation({
      sessions: [
        THIS_ONE,
        HR_EDGE,
        TEAM_IPHONE,
        OLD_ONE,
        session({ id: 'r1', app: 'reports', userAgent: CHROME_ANDROID }),
        session({ id: 'p1', app: 'portal', userAgent: CHROME_ANDROID }),
        session({ id: 'p2', app: 'portal', userAgent: CHROME_ANDROID }),
        session({ id: 'w1', app: 'portal', userAgent: SAFARI_IPHONE }),
      ],
      usesTeamApp: false,
    })
    // Seven other sign-ins on six devices (the two Android sign-ins in the portal are one device).
    expect(c.description).toMatch(
      /^This signs you out on 6 other devices: Edge on Windows \(HR app\), Safari on iPhone \(Team app\), Device not recorded \(App not recorded\), Chrome on Android phone \(Reports\) and 2 more\. You stay signed in here\./
    )
  })

  it('a full list (the server lists 200 at most) may not be all of them: "at least"', () => {
    const many = Array.from({ length: SESSION_LIST_LIMIT - 1 }, (_, i) =>
      session({ id: `kiosk-${i}` })
    )
    const c = signOutOthersConfirmation({ sessions: [THIS_ONE, ...many], usesTeamApp: false })
    expect(c.description).toBe(
      'This signs you out on at least 1 other device: Chrome on Windows (Portal, 199 sign-ins). You stay signed in here.'
    )
    // One short of the limit is the whole list.
    const fewer = signOutOthersConfirmation({
      sessions: [THIS_ONE, ...many.slice(1)],
      usesTeamApp: false,
    })
    expect(fewer.description).toMatch(
      /^This signs you out on 1 other device: Chrome on Windows \(Portal, 198 sign-ins\)\./
    )
  })
})

describe('how many devices a list of sign-ins comes from (UX-20)', () => {
  it('counts a device and an app once, however many times it signed in', () => {
    expect(deviceCount([])).toBe(0)
    expect(deviceCount([THIS_ONE])).toBe(1)
    expect(deviceCount([THIS_ONE, session({ id: 'k1' }), session({ id: 'k2' })])).toBe(1)
    expect(deviceCount([THIS_ONE, HR_EDGE, TEAM_IPHONE, OLD_ONE])).toBe(4)
  })

  it('the same browser in two apps is two devices; two sign-ins with no record are one', () => {
    expect(deviceCount([THIS_ONE, session({ id: 'x', app: 'reports' })])).toBe(2)
    expect(deviceCount([OLD_ONE, session({ id: 'y', app: null, userAgent: null })])).toBe(1)
  })
})

describe('reading DELETE /api/profile/sessions/others, and what is said afterwards', () => {
  it('a success carries how many sessions ended', () => {
    expect(readSignOutOthers({ success: true, data: { sessionsEnded: 2 } })).toEqual({
      ok: true,
      sessionsEnded: 2,
    })
    // A count that is not one is not invented.
    for (const sessionsEnded of [undefined, -1, 1.5, '2', null]) {
      expect(readSignOutOthers({ success: true, data: { sessionsEnded } })).toEqual({
        ok: true,
        sessionsEnded: null,
      })
    }
  })

  it('a failure keeps only its code', () => {
    expect(
      readSignOutOthers({
        success: false,
        code: 'CURRENT_SESSION_UNKNOWN',
        error: 'Could not tell which session you are using now',
      })
    ).toEqual({ ok: false, code: 'CURRENT_SESSION_UNKNOWN' })
    expect(readSignOutOthers({ success: false, error: 'Unauthorized' })).toEqual({
      ok: false,
      code: null,
    })
    expect(readSignOutOthers(undefined)).toEqual({ ok: false, code: null })
  })

  it('"Signed out of N other devices." — singular for one', () => {
    expect(signOutOthersMessage({ ok: true, sessionsEnded: 2 })).toEqual({
      tone: 'ok',
      text: 'Signed out of 2 other devices.',
    })
    expect(signOutOthersMessage({ ok: true, sessionsEnded: 1 })).toEqual({
      tone: 'ok',
      text: 'Signed out of 1 other device.',
    })
  })

  it('counts the devices when the page knows them, never more than the sign-ins that ended', () => {
    // 199 sign-ins on one device: one device was signed out.
    expect(signOutOthersMessage({ ok: true, sessionsEnded: 199 }, 1)).toEqual({
      tone: 'ok',
      text: 'Signed out of 1 other device.',
    })
    expect(signOutOthersMessage({ ok: true, sessionsEnded: 3 }, 2).text).toBe(
      'Signed out of 2 other devices.'
    )
    // The list was out of date: only two sign-ins were still there to end.
    expect(signOutOthersMessage({ ok: true, sessionsEnded: 2 }, 5).text).toBe(
      'Signed out of 2 other devices.'
    )
    // No list to count from: the sign-ins are told as devices, as before.
    expect(signOutOthersMessage({ ok: true, sessionsEnded: 2 }, null).text).toBe(
      'Signed out of 2 other devices.'
    )
    // Nothing ended is nothing ended, whatever the list said.
    expect(signOutOthersMessage({ ok: true, sessionsEnded: 0 }, 3).text).toBe(
      'You were not signed in on any other device.'
    )
  })

  it('nothing left to end, or a count it was not told: still a plain sentence', () => {
    expect(signOutOthersMessage({ ok: true, sessionsEnded: 0 })).toEqual({
      tone: 'ok',
      text: 'You were not signed in on any other device.',
    })
    expect(signOutOthersMessage({ ok: true, sessionsEnded: null })).toEqual({
      tone: 'ok',
      text: 'Your other devices are signed out.',
    })
  })

  it('a failure is a plain sentence, never what the server or the browser said', () => {
    expect(signOutOthersMessage({ ok: false, code: 'CURRENT_SESSION_UNKNOWN' })).toEqual({
      tone: 'error',
      text: 'We could not tell which one is this device, so nothing was signed out. Reload the page and try again.',
    })
    expect(signOutOthersMessage({ ok: false, code: null })).toEqual({
      tone: 'error',
      text: 'Your other devices could not be signed out. Check your connection and try again.',
    })
    expect(signOutOthersMessage({ ok: false, code: 'SOMETHING_ELSE' }).text).toBe(
      'Your other devices could not be signed out. Check your connection and try again.'
    )
  })
})

describe('who uses the Team app, by where they may sign in', () => {
  it('their scopes include the Team app', () => {
    expect(signsInToTeamApp(['portal', 'pwa'])).toBe(true)
    expect(signsInToTeamApp(['pwa'])).toBe(true)
    expect(signsInToTeamApp(['portal', 'hr'])).toBe(false)
    expect(signsInToTeamApp([])).toBe(false)
    expect(signsInToTeamApp(null)).toBe(false)
    expect(signsInToTeamApp(undefined)).toBe(false)
  })
})
