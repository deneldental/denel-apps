/**
 * Plain words on the messaging screens (Fix batch F1: UX-19, 3-9, 3-22).
 *
 * - UX-19: no screen of the portal says a detail is "in braces" (in a dental clinic braces are on
 *   teeth), and the Settings title is "SMS Templates", not "SMS Templates & Placeholders". The idea
 *   is called a "detail", and a detail a message cannot fill is "typed out as it is" for the
 *   patient. (The two server sentences that still said it are fixed on the server side.)
 * - 3-9: a patient text composed in the portal names the clinic as every other patient text does —
 *   Clinic Info's Short name, through `useClinicSmsName()` — not the long name.
 * - 3-22: those texts use hyphens, not the em dash that turns a one-part text into a three-part one.
 */
import { describe, expect, it } from 'vitest'
import { SECTION_TAB_LABELS, SECTION_TITLES } from '@/features/settings/settings-groups'
import { portalSourceFiles, readPortalSource, withoutComments } from './_source-scan'

/**
 * "in braces" / "braces and all": the wrong way to say that a detail the message cannot fill reaches
 * the patient as typed. (The word itself is fine where it is a code name — the `Braces` icon — or the
 * treatment.)
 */
const IN_BRACES = /\b(?:in|with) braces\b|\bbraces and all\b/i

describe('a screen never says a detail is "in braces"', () => {
  it('the scan can see the phrase, and ignores comments, icons and other code', () => {
    expect(IN_BRACES.test(withoutComments("toast.error('the patient gets it in braces')"))).toBe(
      true
    )
    expect(IN_BRACES.test(withoutComments('<p>You write them in braces.</p>'))).toBe(true)
    expect(IN_BRACES.test(withoutComments('`typed, braces and all`'))).toBe(true)
    expect(IN_BRACES.test(withoutComments('// the patient gets it in braces\nconst a = 1'))).toBe(
      false
    )
    expect(IN_BRACES.test(withoutComments("import { Braces } from 'lucide-react'"))).toBe(false)
    expect(IN_BRACES.test(withoutComments('const list = bracedList(names)'))).toBe(false)
  })

  it('no portal source says it outside a comment', () => {
    const offenders = portalSourceFiles().filter((file) =>
      IN_BRACES.test(withoutComments(readPortalSource(file)))
    )
    expect(
      offenders,
      `these files still say "in braces" to a person — say "details", "typed out as it is":\n${offenders.join('\n')}`
    ).toEqual([])
  })
})

describe('Settings names the SMS templates screen plainly', () => {
  it('the title and the tab are "SMS Templates"', () => {
    expect(SECTION_TITLES['sms-templates']).toBe('SMS Templates')
    expect(SECTION_TAB_LABELS['sms-templates']).toBe('SMS Templates')
    for (const title of Object.values(SECTION_TITLES)) expect(title).not.toMatch(/placeholder/i)
  })
})

/** Every place that composes a text for a patient on the portal's side. */
const COMPOSERS = [
  'features/crm/pages/birthdays.tsx',
  'features/crm/pages/follow-ups.tsx',
  'features/crm/pages/recalls.tsx',
  'features/appointments/pages/reminders.tsx',
  'features/messaging/components/birthday-sms-tab.tsx',
  'features/messaging/components/followup-sms-tab.tsx',
]

describe('patient texts composed in the portal', () => {
  it.each(COMPOSERS)('%s signs with the Short name from useClinicSmsName()', (file) => {
    const code = withoutComments(readPortalSource(file))
    expect(code).toMatch(/useClinicSmsName\(\)/)
    expect(code, `${file} still reads the long name`).not.toMatch(/branding\.name/)
  })

  it.each(COMPOSERS)('%s writes its texts with hyphens, not dashes (3-22)', (file) => {
    const code = withoutComments(readPortalSource(file))
    const texts = code.match(/`[^`]*\$\{clinicName\}[^`]*`/g) ?? []
    expect(texts.length, `${file} composes no text with the clinic's name`).toBeGreaterThan(0)
    for (const text of texts) expect(text, text).not.toMatch(/[—–]/)
  })
})
