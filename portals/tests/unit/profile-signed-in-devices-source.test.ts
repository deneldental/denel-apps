/**
 * Guard: My profile shows "Where you're signed in" in BOTH apps, wired the same way (Task 4.7).
 *
 * The section is one shared block (`SignedInDevices` in `@denel/ui/blocks`) and its decisions are
 * pure functions of `@denel/utils`; each app's page only fetches and wires it. The portal's page is
 * tested in the browser (profile-signed-in-devices.test.tsx); the HR app has no DOM tests, so this
 * reads both pages' source and fails when either stops rendering the section, renders it before the
 * password, drops the confirmation it needs (a `confirm` whose dialog is never mounted never
 * answers, and the button would hang), or wires it differently. The two apps' fetching and wiring
 * files are kept byte-identical, so the portal's DOM tests speak for the HR app's copy too.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PORTAL_SRC, readPortalSource, withoutComments } from './_source-scan'

const HR_SRC = join(PORTAL_SRC, '../../hr/src')
const readHrSource = (relativePath: string) => readFileSync(join(HR_SRC, relativePath), 'utf8')

const PAGES = {
  portal: withoutComments(readPortalSource('features/profile/pages/index.tsx')),
  hr: withoutComments(readHrSource('features/profile/pages/index.tsx')),
}

describe('both My profile pages show where you are signed in', () => {
  it.each(
    Object.entries(PAGES)
  )('the %s page renders SignedInDevices, after the password', (_app, page) => {
    expect(page).toMatch(/<SignedInDevices\b/)
    expect(page.indexOf('<SignedInDevices')).toBeGreaterThan(page.indexOf('<ChangeOwnPasswordForm'))
  })

  it.each(
    Object.entries(PAGES)
  )('the %s page hands it the list, the retry, the sign-out, its own confirmation and the Team-app rule', (_app, page) => {
    expect(page).toMatch(/devices=\{ownSessions\.devices\}/)
    expect(page).toMatch(/error=\{ownSessions\.failed\}/)
    expect(page).toMatch(/onRetry=\{ownSessions\.retry\}/)
    expect(page).toMatch(/onSignOutOthers=\{ownSessions\.signOutOthers\}/)
    expect(page).toMatch(/const \{ confirm, confirmDialog \} = useConfirm\(\)/)
    expect(page).toMatch(/confirm=\{confirm\}/)
    // The dialog the confirmation opens must be on the page, or the question is never asked.
    expect(page).toMatch(/\{confirmDialog\}/)
    expect(page).toMatch(/usesTeamApp=\{signsInToTeamApp\(permissions\?\.scopes\)\}/)
    expect(page).toMatch(/const ownSessions = useOwnSessions\(\)/)
  })

  // UX-14: a password change ends every other session and replaces this one, so the list read before
  // it is wrong. Both pages hand the form a way to read it again; the portal's page is also tested in
  // the browser (profile-page.test.tsx), the HR app's only here.
  it.each(
    Object.entries(PAGES)
  )('the %s page reads the devices again after a password change', (_app, page) => {
    expect(page).toMatch(
      /<ChangeOwnPasswordForm[\s\S]*?onChanged=\{ownSessions\.retry\}[\s\S]*?\/>/
    )
    // …and the form is above the list, where the person is looking when it changes.
    expect(page.indexOf('<ChangeOwnPasswordForm')).toBeLessThan(page.indexOf('<SignedInDevices'))
  })

  it('the two apps fetch and wire it with the same code', () => {
    for (const file of [
      'features/profile/own-sessions.ts',
      'features/profile/use-own-sessions.ts',
    ]) {
      expect(readHrSource(file), file).toBe(readPortalSource(file))
    }
  })

  it('the scan itself can see the section (so it cannot go blind)', () => {
    expect(withoutComments('<SignedInDevices devices={x} />')).toMatch(/<SignedInDevices\b/)
    expect(withoutComments('{/* <SignedInDevices devices={x} /> */}')).not.toMatch(
      /<SignedInDevices\b/
    )
    expect(withoutComments('// <SignedInDevices />')).not.toMatch(/<SignedInDevices\b/)
  })
})
