/**
 * Guard: My profile shows the recovery administrator's note in BOTH apps, wired the same way
 * (audit 2, L2-13).
 *
 * The note is one shared block (`RecoveryAccountNote` in `@denel/ui/blocks`) showing one sentence
 * (`RECOVERY_ACCOUNT_NOTE` in `@denel/utils`); each app's page decides only WHEN to show it, from the
 * permissions payload. The portal's page is rendered in the browser (profile-page.test.tsx); the HR app
 * has no DOM tests, so this reads both pages' source and fails when either stops showing the note,
 * shows it for anyone but the account the payload names, puts it below the password form, or carries
 * a copy of the sentence of its own.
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

describe('both My profile pages show the recovery administrator’s note', () => {
  it.each(
    Object.entries(PAGES)
  )('the %s page shows it only for the account the payload names, above the password form', (_app, page) => {
    expect(page).toMatch(
      /permissions\?\.recoveryAccount\s*\?\s*<RecoveryAccountNote\s*\/>\s*:\s*null/
    )
    expect(page.indexOf('<RecoveryAccountNote')).toBeLessThan(
      page.indexOf('<ChangeOwnPasswordForm')
    )
  })

  it.each(
    Object.entries(PAGES)
  )('the %s page uses the shared block and holds no copy of the sentence', (_app, page) => {
    expect(page).toMatch(/RecoveryAccountNote[\s\S]*from '@denel\/ui\/blocks'/)
    expect(page).not.toContain('recovery administrator')
    expect(page).not.toContain('will not last')
  })

  it('the scan itself can see the note (so it cannot go blind)', () => {
    expect(withoutComments('{x ? <RecoveryAccountNote /> : null}')).toMatch(
      /<RecoveryAccountNote\s*\/>/
    )
    expect(withoutComments('{/* <RecoveryAccountNote /> */}')).not.toMatch(/<RecoveryAccountNote\b/)
  })
})
