/**
 * P1-25 — the words and decisions behind the staff page's Sessions tab ("Signed-in devices"),
 * pulled out of the component so they run without a browser.
 *
 * The server enforces who may sign whom out (`canManageSessionsOf`, owner's answer OQ-5a), that
 * signing out needs staff:update, and that nobody ends the session they are using from here. These
 * pin that the tab offers exactly that, in words a clinic HR administrator reads without help.
 * Every control the tab shows is decided here (review M13): a tab that rendered Sign out for
 * everyone would have to bypass these functions.
 */
import { describe, expect, it } from 'vitest'
import {
  addressIsHidden,
  appLabel,
  describeAddress,
  describeDevice,
  describeLastActive,
  everywhereAction,
  LAST_ACTIVE_NOTE,
  listLimitNote,
  loadFailure,
  rowAction,
  sessionsIntro,
  signedOutEverywhereMessage,
  signedOutOneMessage,
  signOutEverywhereConfirmation,
  signOutOneConfirmation,
  signOutRules,
  usesTeamApp,
} from '@/features/staff/session-display'

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const CHROME_ANDROID =
  'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
const EDGE_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0'

/** An HR administrator (may update staff records), an administrator, and a viewer who may only read. */
const HR_ADMIN = { isAdministrator: false, canUpdateStaff: true }
const ADMIN = { isAdministrator: true, canUpdateStaff: true }
const VIEWER = { isAdministrator: false, canUpdateStaff: false }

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

describe('the app labels and the introduction', () => {
  it('names each app in plain words, and an old session as app not recorded', () => {
    expect(appLabel('portal')).toBe('Portal')
    expect(appLabel('hr')).toBe('HR app')
    expect(appLabel('pwa')).toBe('Team app')
    expect(appLabel('reports')).toBe('Reports')
    expect(appLabel('patient')).toBe('Patient app')
    expect(appLabel(null)).toBe('App not recorded')
    expect(appLabel('something-new' as never)).toBe('App not recorded')
  })

  // UX-20: it listed "Where Jane is signed in: the portal, the HR app, …", which reads as a status, as
  // if Jane were signed in to all four. It is her sign-ins, in whichever of the four.
  it('the introduction names every app a session can belong to, reports included, as sign-ins', () => {
    expect(sessionsIntro('Ama Owusu', false)).toBe(
      "Ama Owusu's sign-ins on the portal, HR app, Reports and Team app. Signing a device out makes the next thing done on it ask for a sign-in."
    )
    expect(sessionsIntro('Ama Owusu', true)).toMatch(
      /^Your sign-ins on the portal, HR app, Reports and Team app\./
    )
    expect(sessionsIntro('Ama Owusu', false)).not.toMatch(/^Where /)
  })
})

describe('the address', () => {
  it('a null or empty address says it was not recorded', () => {
    expect(describeAddress(null)).toBe('Network address: Not recorded')
    expect(describeAddress('')).toBe('Network address: Not recorded')
    expect(describeAddress('41.66.10.20')).toBe('Network address: 41.66.10.20')
  })

  it('the address is hidden exactly where the server leaves it out: someone the viewer may not sign out', () => {
    for (const role of ['doctor', 'hr_admin', 'external_trainer', 'admin', 'clinic_manager']) {
      expect(addressIsHidden(false, role), role).toBe(true)
      expect(addressIsHidden(true, role), role).toBe(false)
    }
    for (const role of ['staff', 'receptionist', 'lab_technician', null]) {
      expect(addressIsHidden(false, role), String(role)).toBe(false)
    }
  })

  // Task 4.8, carry-over (a): an HR Administrator may not sign themself out from here, but the
  // addresses on their OWN record are theirs to see (the server sends them).
  it('a person always sees their own addresses, whoever may sign them out', () => {
    for (const role of ['hr_admin', 'doctor', 'external_trainer', 'admin', 'clinic_manager']) {
      expect(addressIsHidden(false, role, true), role).toBe(false)
      // Someone else's with that role stay hidden.
      expect(addressIsHidden(false, role, false), role).toBe(true)
    }
    expect(addressIsHidden(true, 'admin', true)).toBe(false)
  })

  it('for someone the viewer may not sign out, the address is Hidden (the server sends none)', () => {
    expect(describeAddress(null, { hidden: true })).toBe('Network address: Hidden')
    // Even if one came, it is not shown.
    expect(describeAddress('41.66.10.20', { hidden: true })).toBe('Network address: Hidden')
  })
})

describe('last active, in clinic days', () => {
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
})

describe('the list', () => {
  it('says it shows the 200 most recent only when 200 came back', () => {
    expect(listLimitNote(200)).toBe('Showing the 200 most recent sign-ins.')
    expect(listLimitNote(199)).toBeNull()
    expect(listLimitNote(0)).toBeNull()
  })

  it('a refusal reads as a refusal, with no Try again; anything else can be tried again', () => {
    expect(loadFailure({ code: 'NOT_ALLOWED', error: 'whatever the server said' })).toEqual({
      message: "You are not allowed to see this person's devices.",
      canRetry: false,
    })
    expect(loadFailure({ error: 'Request cancelled or timed out' })).toEqual({
      message: 'Could not load the signed-in devices.',
      canRetry: true,
    })
  })
})

describe('can this viewer sign this person out', () => {
  it('an HR administrator: only Staff, Receptionist, Lab Technician or no role', () => {
    for (const role of ['staff', 'receptionist', 'lab_technician', null]) {
      expect(signOutRules(HR_ADMIN, role, false), String(role)).toEqual({
        allowed: true,
        reason: null,
      })
    }
    for (const role of ['doctor', 'hr_admin', 'external_trainer', 'admin']) {
      expect(signOutRules(HR_ADMIN, role, false), role).toEqual({
        allowed: false,
        reason: 'Only an Administrator can sign this person out.',
      })
    }
  })

  it('an administrator: anyone', () => {
    for (const role of ['doctor', 'hr_admin', 'external_trainer', 'admin', 'staff', null]) {
      expect(signOutRules(ADMIN, role, false).allowed, String(role)).toBe(true)
    }
  })

  it('a viewer without staff:update sees the list but is never offered Sign out, and is told so', () => {
    for (const role of ['staff', 'receptionist', null, 'doctor']) {
      expect(signOutRules(VIEWER, role, false), String(role)).toEqual({
        allowed: false,
        reason: 'You can look, but not sign people out.',
      })
    }
    const rules = signOutRules(VIEWER, 'staff', false)
    expect(rowAction({ isCurrent: false }, rules)).toEqual({
      kind: 'not-allowed',
      note: 'You can look, but not sign people out.',
    })
    expect(everywhereAction(rules, false).kind).toBe('not-allowed')
  })

  // Task 4.7: My profile's "Sign out my other devices" lets anyone end their own other sessions,
  // so the sentence on their own record says where.
  it('an HR administrator on their own record is told who can do it here, and where they can do it themselves', () => {
    expect(signOutRules(HR_ADMIN, 'hr_admin', true)).toEqual({
      allowed: false,
      reason:
        'Only an Administrator can sign you out of your other devices from here. To sign out your own other devices, use My profile.',
    })
    expect(everywhereAction(signOutRules(HR_ADMIN, 'hr_admin', true), true)).toEqual({
      kind: 'not-allowed',
      note: 'Only an Administrator can sign you out of your other devices from here. To sign out your own other devices, use My profile.',
    })
  })

  it('anyone on their own record who cannot sign people out is pointed to My profile', () => {
    expect(signOutRules(VIEWER, 'staff', true)).toEqual({
      allowed: false,
      reason:
        'You can look, but not sign people out. To sign out your own other devices, use My profile.',
    })
    for (const role of ['doctor', 'external_trainer', 'admin', 'clinic_manager']) {
      expect(signOutRules(HR_ADMIN, role, true).reason, role).toMatch(
        /To sign out your own other devices, use My profile\.$/
      )
    }
  })

  it('…but never on someone else’s record, and never where the button is offered', () => {
    for (const role of ['doctor', 'hr_admin', 'admin']) {
      expect(signOutRules(HR_ADMIN, role, false).reason, role).not.toMatch(/My profile/)
    }
    expect(signOutRules(VIEWER, 'staff', false).reason).not.toMatch(/My profile/)
    expect(signOutRules(ADMIN, 'admin', true)).toEqual({ allowed: true, reason: null })
    expect(signOutRules(HR_ADMIN, 'staff', true)).toEqual({ allowed: true, reason: null })
  })

  it('a row: the session in use is never offered, with the reason; others follow the rule', () => {
    const allowed = signOutRules(ADMIN, 'admin', true)
    expect(rowAction({ isCurrent: true }, allowed)).toEqual({
      kind: 'current',
      // "device", as My profile says it; the menu item it points to is "Sign out" (UX-20).
      note: 'You are using this device now. To end it, sign out from your menu.',
    })
    expect(rowAction({ isCurrent: false }, allowed)).toEqual({ kind: 'sign-out' })
    expect(rowAction({ isCurrent: false }, signOutRules(HR_ADMIN, 'doctor', false))).toEqual({
      kind: 'not-allowed',
      note: 'Only an Administrator can sign this person out.',
    })
  })

  it('"sign out everywhere" keeps your own session, and is offered only where allowed', () => {
    expect(everywhereAction(signOutRules(ADMIN, 'staff', false), false)).toEqual({
      kind: 'available',
      label: 'Sign out everywhere',
    })
    expect(everywhereAction(signOutRules(ADMIN, 'admin', true), true)).toEqual({
      kind: 'available',
      label: 'Sign out my other devices',
    })
    expect(everywhereAction(signOutRules(HR_ADMIN, 'doctor', false), false)).toEqual({
      kind: 'not-allowed',
      note: 'Only an Administrator can sign this person out.',
    })
  })
})

describe('who uses the Team app (the text-code and SIM sentences are only for them)', () => {
  it('by the role, or by a Team-app session in the list', () => {
    expect(usesTeamApp('staff', [])).toBe(true)
    expect(usesTeamApp('receptionist', [])).toBe(true)
    expect(usesTeamApp('lab_technician', [])).toBe(true)
    for (const role of ['doctor', 'hr_admin', 'admin', 'external_trainer', null]) {
      expect(usesTeamApp(role, [{ app: 'portal' }, { app: null }]), String(role)).toBe(false)
    }
    // Someone who signed in to the Team app does use it, whatever the role says.
    expect(usesTeamApp('doctor', [{ app: 'pwa' }])).toBe(true)
  })
})

describe('the confirmations', () => {
  const PHONE = describeDevice(SAFARI_IPHONE)
  const LAPTOP = describeDevice(CHROME_WINDOWS)
  const UNKNOWN = describeDevice('')

  it('sign out everywhere, for a Team-app user: the phones need a new code next time, and the SIM must be blocked', () => {
    const c = signOutEverywhereConfirmation({
      personName: 'Ama Owusu',
      viewingSelf: false,
      usesTeamApp: true,
    })
    expect(c.title).toBe('Sign Ama Owusu out everywhere?')
    expect(c.description).toContain('the portal, HR app, Reports or Team app')
    expect(c.description).toContain('the next time each one has to sign in')
    expect(c.description).toMatch(/block the SIM/)
    expect(c.confirmLabel).toBe('Sign out everywhere')
    expect(c.tone).toBe('destructive')
  })

  it('sign out everywhere, for someone who never uses the Team app: no word about phones or SIMs', () => {
    const c = signOutEverywhereConfirmation({
      personName: 'Dr Kofi Mensah',
      viewingSelf: false,
      usesTeamApp: false,
    })
    expect(c.description).not.toMatch(/SIM|text code|phone/)
  })

  it('for yourself, it says this device stays signed in', () => {
    const c = signOutEverywhereConfirmation({
      personName: 'Ama Owusu',
      viewingSelf: true,
      usesTeamApp: true,
    })
    expect(c.title).toBe('Sign out your other devices?')
    expect(c.description).toContain('This device stays signed in.')
    expect(c.description).toMatch(/block the SIM/)
  })

  it('one Team-app device: the phones need a new code the next time each signs in, and the SIM warning is given', () => {
    const c = signOutOneConfirmation({
      personName: 'Ama Owusu',
      device: PHONE,
      app: 'pwa',
      viewingSelf: false,
      usesTeamApp: true,
    })
    expect(c.title).toBe('Sign Ama Owusu out of Safari on iPhone?')
    expect(c.description).toContain('the Team app')
    expect(c.description).toContain(
      "Ama Owusu's phones also stop being trusted, so the Team app asks for a new text code the next time each one has to sign in."
    )
    expect(c.description).toMatch(/block the SIM/)
    expect(c.confirmLabel).toBe('Sign out')
  })

  it('one portal device: no word about phones', () => {
    const c = signOutOneConfirmation({
      personName: 'Ama Owusu',
      device: LAPTOP,
      app: 'portal',
      viewingSelf: false,
      usesTeamApp: true,
    })
    expect(c.description).toContain('the portal')
    expect(c.description).not.toMatch(/SIM|text code/)
  })

  it('an unrecorded session of someone who never uses the Team app: no word about phones', () => {
    const c = signOutOneConfirmation({
      personName: 'Dr Kofi Mensah',
      device: UNKNOWN,
      app: null,
      viewingSelf: false,
      usesTeamApp: false,
    })
    expect(c.description).not.toMatch(/SIM|text code|phone/)
  })

  it('a device the agent does not name is "this device", never "Device not recorded"', () => {
    const c = signOutOneConfirmation({
      personName: 'Ama Owusu',
      device: UNKNOWN,
      app: 'pwa',
      viewingSelf: false,
      usesTeamApp: true,
    })
    expect(c.title).toBe('Sign Ama Owusu out of this device?')
    expect(
      c.description.startsWith('This device is signed out of the Team app straight away.')
    ).toBe(true)
    expect(`${c.title} ${c.description}`).not.toMatch(/not recorded|Unknown device/)
    expect(
      signedOutOneMessage({
        personName: 'Ama Owusu',
        device: UNKNOWN,
        viewingSelf: false,
        trustedDevicesCleared: false,
      })
    ).toBe('Ama Owusu was signed out of this device.')
    expect(
      signedOutOneMessage({
        personName: 'Ama Owusu',
        device: PHONE,
        viewingSelf: false,
        trustedDevicesCleared: true,
      })
    ).toBe(
      "Ama Owusu was signed out of Safari on iPhone. Ama Owusu's phones need a new text code the next time each one has to sign in to the Team app."
    )
  })

  // UX-20: "(3 sessions ended)" was the one place a person read "session"; My profile says
  // "Signed out of 3 other devices." The same words here.
  it('the result of "everywhere" counts devices, and keeps quiet about phones for non-Team-app users', () => {
    expect(
      signedOutEverywhereMessage({
        personName: 'Ama Owusu',
        sessionsEnded: 3,
        viewingSelf: false,
        usesTeamApp: true,
      })
    ).toBe(
      'Ama Owusu is signed out everywhere: 3 devices signed out. Every phone needs a new text code the next time it has to sign in.'
    )
    expect(
      signedOutEverywhereMessage({
        personName: 'Dr Kofi Mensah',
        sessionsEnded: 1,
        viewingSelf: false,
        usesTeamApp: false,
      })
    ).toBe('Dr Kofi Mensah is signed out everywhere: 1 device signed out.')
  })

  it('counts the devices the tab listed, not the sign-ins the server ended', () => {
    expect(
      signedOutEverywhereMessage({
        personName: 'Ama Owusu',
        sessionsEnded: 9,
        devices: 2,
        viewingSelf: false,
        usesTeamApp: false,
      })
    ).toBe('Ama Owusu is signed out everywhere: 2 devices signed out.')
    // Never more than the sign-ins that really ended.
    expect(
      signedOutEverywhereMessage({
        personName: 'Ama Owusu',
        sessionsEnded: 1,
        devices: 4,
        viewingSelf: false,
        usesTeamApp: false,
      })
    ).toBe('Ama Owusu is signed out everywhere: 1 device signed out.')
  })

  it('nothing to end: says the person was not signed in anywhere', () => {
    expect(
      signedOutEverywhereMessage({
        personName: 'Ama Owusu',
        sessionsEnded: 0,
        viewingSelf: false,
        usesTeamApp: true,
      })
    ).toBe('Ama Owusu was not signed in anywhere.')
  })

  it('on your own record it says what My profile says, and that this device stays signed in', () => {
    expect(
      signedOutEverywhereMessage({
        personName: 'Ama Owusu',
        sessionsEnded: 2,
        viewingSelf: true,
        usesTeamApp: false,
      })
    ).toBe('Signed out of 2 other devices. This device stays signed in.')
    expect(
      signedOutEverywhereMessage({
        personName: 'Ama Owusu',
        sessionsEnded: 0,
        viewingSelf: true,
        usesTeamApp: false,
      })
    ).toBe('You were not signed in on any other device. This device stays signed in.')
    expect(
      signedOutEverywhereMessage({
        personName: 'Ama Owusu',
        sessionsEnded: 1,
        viewingSelf: true,
        usesTeamApp: true,
      })
    ).toBe(
      'Signed out of 1 other device. This device stays signed in. Every phone needs a new text code the next time it has to sign in.'
    )
  })

  it('no sentence of the tab says "session" to a person any more, except the one in use', () => {
    const all = [
      sessionsIntro('Ama Owusu', false),
      sessionsIntro('Ama Owusu', true),
      signedOutEverywhereMessage({
        personName: 'Ama Owusu',
        sessionsEnded: 3,
        viewingSelf: false,
        usesTeamApp: true,
      }),
      signedOutEverywhereMessage({
        personName: 'Ama Owusu',
        sessionsEnded: 3,
        viewingSelf: true,
        usesTeamApp: true,
      }),
      signOutEverywhereConfirmation({ personName: 'Ama', viewingSelf: true, usesTeamApp: true })
        .description,
      signOutEverywhereConfirmation({ personName: 'Ama', viewingSelf: false, usesTeamApp: true })
        .description,
    ]
    for (const sentence of all) expect(sentence).not.toMatch(/session/i)
  })
})
