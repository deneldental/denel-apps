/**
 * The text sender name has ONE home: the Hubtel page (walk problem P1-06).
 *
 * `BrandingConfig.smsSenderId` is kept as the last fallback the server reads (lib/sms.ts), but no
 * screen may read it any more. The Bulk SMS form used to pre-fill its "From" box with it, which
 * sent every bulk text under the Clinic Info value instead of Hubtel's — "one place" was false the
 * moment one screen still read the other. This reads the portal's source and fails, naming the
 * file, when a screen reads it again.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PORTAL_SRC, portalSourceFiles, readPortalSource, withoutComments } from './_source-scan'

/** The two files that DECLARE the field and its built-in default; nothing else may use it. */
const ALLOWED: Record<string, string> = {
  'lib/actions/branding.ts': 'the type of the branding payload',
  'lib/branding-context.tsx': 'the built-in default before the first fetch',
}

const READS = /\bsmsSenderId\b/

/** The three screens that send a text with a "From" box. */
const SMS_TABS = [
  'features/messaging/components/bulk-sms-tab.tsx',
  'features/messaging/components/birthday-sms-tab.tsx',
  'features/messaging/components/followup-sms-tab.tsx',
]

describe('the SMS sender name is read in one place only', () => {
  it('the scan itself can see a read (so it cannot go blind)', () => {
    expect(
      READS.test(withoutComments('const [from, setFrom] = useState(branding.smsSenderId)'))
    ).toBe(true)
    expect(READS.test(withoutComments('placeholder={branding.smsSenderId}'))).toBe(true)
    expect(READS.test(withoutComments('// the old box read smsSenderId'))).toBe(false)
    expect(READS.test(withoutComments('/* smsSenderId */ const a = 1'))).toBe(false)
    expect(READS.test(withoutComments('{/* smsSenderId */}'))).toBe(false)
  })

  it('names a reason for every file it lets through', () => {
    for (const [file, reason] of Object.entries(ALLOWED))
      expect(reason.length, file).toBeGreaterThan(10)
  })

  it('no portal screen outside lib/actions/branding.ts and branding-context.tsx reads smsSenderId', () => {
    const readers = portalSourceFiles()
      .filter((file) => !(file in ALLOWED))
      .filter((file) => READS.test(withoutComments(readFileSync(join(PORTAL_SRC, file), 'utf8'))))

    expect(
      readers,
      `these screens read the legacy sender name — the Hubtel page is its only home:\n${readers.join('\n')}`
    ).toEqual([])
  })

  it('every text-sending form passes its From box through senderForSend', () => {
    for (const file of SMS_TABS) {
      const code = withoutComments(readPortalSource(file))
      // A send is a mutation call, or a direct `await sendSMS(...)` (the Bulk tab reads the server's
      // counts, which the mutation helper would drop — final review R2-1).
      const sends =
        (code.match(/\.mutateAsync\(/g) ?? []).length +
        (code.match(/await sendSMS\(/g) ?? []).length
      const wrapped =
        (code.match(/from:\s*senderForSend\(from\)/g) ?? []).length +
        (code.match(/await sendSMS\([^)]*senderForSend\(from\)/g) ?? []).length

      expect(sends, `${file} sends nothing`).toBeGreaterThan(0)
      expect(wrapped, `${file}: every send must go through senderForSend(from)`).toBe(sends)
      // And the box starts empty: blank means "use the clinic's sender name".
      expect(code, file).toMatch(/const \[from, setFrom\] = useState\(''\)/)
    }
  })
})
