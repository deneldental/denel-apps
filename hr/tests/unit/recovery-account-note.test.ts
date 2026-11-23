/**
 * My profile in the HR app tells the recovery administrator that their password does not last
 * (audit 2, L2-13). The HR app has no DOM tests, so this pins in Node what the page decides:
 *
 *   - the sentence it shows is the one `@denel/utils` owns (the portal's page shows the same
 *     words, from the same block), and says what the account is, that its password is set again
 *     every time the system is updated, and what to do instead;
 *   - the page shows the note only when the permissions payload says `recoveryAccount`, and above
 *     the password form — read from the page's source, since there is no browser to render it;
 *   - the payload type carries the flag.
 *
 * The portal's DOM test (portals/tests/unit/profile-page.test.tsx) renders the same block.
 */
import { RECOVERY_ACCOUNT_NOTE } from '@denel/utils'
import { describe, expect, it } from 'vitest'
import { readHrCode } from './_source'

describe('the recovery administrator’s note', () => {
  it('says what the account is, that its password is reset at every update, and what to do instead', () => {
    expect(RECOVERY_ACCOUNT_NOTE).toBe(
      'This is the recovery administrator account. Its password is reset to the stored value every time the system is updated, so a password you set here will not last. Create your own administrator account for daily use.'
    )
  })

  // Whole words only, and no regular-expression escape to get wrong.
  const JARGON = ['api', 'database', 'deploy', 'doppler', 'env', 'seed', 'server', 'sql', 'token']
  const jargonIn = (text: string) =>
    (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((word) => JARGON.includes(word))

  it('is plain words for a clinic owner', () => {
    expect(jargonIn(RECOVERY_ACCOUNT_NOTE)).toEqual([])
    expect(RECOVERY_ACCOUNT_NOTE.split('. ')).toHaveLength(3)
  })

  it('the jargon check sees env, seed and deploy (so it cannot go blind)', () => {
    expect(jargonIn('The env file is read by the seed script on every deploy.')).toEqual([
      'env',
      'seed',
      'deploy',
    ])
  })
})

describe('the HR My profile page', () => {
  const page = readHrCode('features/profile/pages/index.tsx')

  it('shows the note only when the payload says this is the recovery account', () => {
    expect(page).toMatch(
      /permissions\?\.recoveryAccount\s*\?\s*<RecoveryAccountNote\s*\/>\s*:\s*null/
    )
  })

  it('shows it above the password form', () => {
    expect(page.indexOf('<RecoveryAccountNote')).toBeGreaterThan(-1)
    expect(page.indexOf('<RecoveryAccountNote')).toBeLessThan(
      page.indexOf('<ChangeOwnPasswordForm')
    )
  })

  it('imports the shared block, not a copy of the sentence', () => {
    expect(page).toMatch(/RecoveryAccountNote,?\s*[\s\S]*from '@denel\/ui\/blocks'/)
    expect(page).not.toContain('recovery administrator')
  })

  it('the permissions payload type carries the flag the page reads', () => {
    expect(readHrCode('shared/hooks/use-auth-permissions.ts')).toMatch(/recoveryAccount\?: boolean/)
  })
})
