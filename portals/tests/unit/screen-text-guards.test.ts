/**
 * Guards for the wording, formats, colours and targets of the screens fix batch F2b changed
 * (UX-22, UX-25, UX-26) — a source scan, with the comments taken out by the real scanner
 * (`_source-scan.ts`: it knows strings, template literals, JSX text and regular expressions from real
 * comments), because a browser is not there to look.
 *
 *   - UX-25  Error text uses `text-destructive-text` (4.5:1 or better, light and dark), not the
 *            button red `text-destructive` (3.76:1 on white). A file listed here may keep the bare
 *            token only on an icon or a button's own colour, named below with the reason; anything
 *            else fails with the line. The token's values are pinned in error-text-contrast.test.ts.
 *   - UX-25  Hints and chips of the Services step 3 are at least 12 px; the HR tax note has a dark
 *            variant; "Unsaved changes" is amber-700.
 *   - UX-22  One spelling ("Email", "Specialisation") and one date format (`formatDateTime`) on these
 *            screens.
 *   - UX-26  Icon buttons on the reminders screens are at least 32 px.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PORTAL_SRC, withoutComments } from './_source-scan'

const ROOT = join(PORTAL_SRC, '../..')
const read = (path: string) => withoutComments(readFileSync(join(ROOT, path), 'utf8'))

/** Every line of `text` holding the bare `text-destructive` token (not `-text`, `-foreground`, …). */
function bareDestructive(text: string): string[] {
  return text.split('\n').filter((line) => /text-destructive(?![-\w])/.test(line))
}

/**
 * The screens whose inline error text moved to `text-destructive-text`. `leftover`: the lines that
 * may keep the bare token, and why (an icon is a graphic: 3:1 is its floor and the button red has
 * 3.76:1).
 */
const ERROR_TEXT: Array<{ file: string; leftover?: Array<[snippet: string, why: string]> }> = [
  // sign-in and recovery
  { file: 'portals/src/features/auth/pages/login/index.tsx' },
  { file: 'portals/src/features/auth/pages/forgot-password/index.tsx' },
  { file: 'portals/src/features/auth/pages/change-password/index.tsx' },
  { file: 'portals/src/features/auth/pages/reset-password/index.tsx' },
  { file: 'hr/src/features/auth/pages/login.tsx' },
  { file: 'hr/src/features/auth/pages/forgot-password.tsx' },
  { file: 'hr/src/features/auth/pages/change-password.tsx' },
  { file: 'packages/ui/src/blocks/auth.tsx' },
  // My profile (both apps share the block)
  { file: 'packages/ui/src/blocks/profile.tsx' },
  { file: 'portals/src/features/profile/pages/index.tsx' },
  { file: 'hr/src/features/staff/components/staff-sessions-tab.tsx' },
  // the reminder stage and template notices, the messaging notices
  { file: 'portals/src/features/settings/components/appointment-reminders-section.tsx' },
  {
    file: 'portals/src/features/crm/pages/sms-templates.tsx',
    leftover: [['<Trash2 className="h-3.5 w-3.5 text-destructive" />', 'a red bin icon']],
  },
  { file: 'portals/src/features/messaging/components/bulk-sms-tab.tsx' },
  { file: 'portals/src/features/messaging/components/birthday-sms-tab.tsx' },
  { file: 'portals/src/features/messaging/components/followup-sms-tab.tsx' },
  { file: 'portals/src/features/crm/pages/holidays.tsx' },
  // the problem written under a box of the specialist forms (final review R3a-07)
  { file: 'portals/src/features/specialists/components/field-problem.tsx' },
  {
    file: 'portals/src/features/services/components/service-doctors-section.tsx',
    leftover: [['<Trash2 className="h-4 w-4 text-destructive" />', 'a red bin icon']],
  },
  // the Integrations pages named by UX-24
  { file: 'portals/src/features/integrations/components/cron-engine-config-card.tsx' },
  { file: 'portals/src/features/integrations/components/hubtel-config-card.tsx' },
  // the delete reason and the action refusal on the HR staff list
  {
    file: 'hr/src/features/staff/pages/staff.tsx',
    leftover: [['<Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-destructive"', 'a red bin icon']],
  },
  {
    file: 'hr/src/features/staff/components/registrations-panel.tsx',
    leftover: [['hover:text-destructive rounded-full', 'a hover colour on an icon button']],
  },
  // The access screens and the specialist sheets (F2a's files, converted in the follow-up).
  { file: 'hr/src/features/access-management/components/role-permission-matrix.tsx' },
  { file: 'hr/src/features/staff/components/edit-access-sheet.tsx' },
  {
    file: 'hr/src/features/staff/components/permissions-tab.tsx',
    leftover: [['<ShieldOff className="mt-0.5 h-4 w-4 shrink-0 text-destructive"', 'a red icon']],
  },
  { file: 'portals/src/features/access-management/components/role-permission-matrix.tsx' },
  { file: 'portals/src/features/access-management/pages/pwa-matrix.tsx' },
  {
    file: 'portals/src/features/access-management/pages/patients.tsx',
    leftover: [
      [
        'className="h-7 w-7 text-destructive hover:text-destructive shrink-0"',
        'an icon-only button',
      ],
      ['className="h-7 text-xs text-destructive hover:text-destructive"', 'a button’s own colour'],
    ],
  },
  { file: 'portals/src/features/specialists/components/add-specialist-sheet.tsx' },
  { file: 'portals/src/features/specialists/components/edit-specialist-sheet.tsx' },
  { file: 'portals/src/features/specialists/components/grant-login-dialog.tsx' },
  {
    file: 'portals/src/features/staff/components/permissions-tab.tsx',
    leftover: [['<ShieldOff className="mt-0.5 h-4 w-4 shrink-0 text-destructive"', 'a red icon']],
  },
  {
    file: 'portals/src/features/users/components/bundles-section.tsx',
    leftover: [
      ['className="h-8 w-8 text-destructive hover:text-destructive"', 'an icon-only button'],
    ],
  },
  {
    file: 'portals/src/features/users/components/roles-section.tsx',
    leftover: [
      ['className="h-8 w-8 text-destructive hover:text-destructive"', 'an icon-only button'],
    ],
  },
]

describe('error text is readable (UX-25)', () => {
  it.each(ERROR_TEXT)('$file', ({ file, leftover = [] }) => {
    const text = read(file)
    const left = bareDestructive(text).filter(
      (line) => !leftover.some(([snippet]) => line.includes(snippet))
    )
    expect(left, `these lines keep the low-contrast text-destructive:\n${left.join('\n')}`).toEqual(
      []
    )
    // …and the file really uses the readable one somewhere (a deleted line would pass the check above).
    expect(text, file).toContain('text-destructive-text')
  })

  it('the scan sees the bare token and leaves the foreground and text variants alone', () => {
    expect(bareDestructive('<p className="text-sm text-destructive">x</p>')).toHaveLength(1)
    expect(bareDestructive('className="hover:text-destructive"')).toHaveLength(1)
    expect(bareDestructive('className="text-destructive-text"')).toEqual([])
    expect(bareDestructive('className="bg-destructive text-destructive-foreground"')).toEqual([])
  })
})

describe('small text and low-contrast colours (UX-25)', () => {
  it('the doctors step of a service has no 10 or 11 px text', () => {
    expect(
      read('portals/src/features/services/components/service-doctors-section.tsx')
    ).not.toMatch(/text-\[1[01]px\]/)
  })

  it('the HR tax note has a dark-mode colour (HR follows the system setting)', () => {
    expect(read('hr/src/features/tax-config/pages/index.tsx')).toContain(
      'text-amber-700 dark:text-amber-400'
    )
  })

  it('the Integrations status badges are readable sizes and amber-800 text on amber-50', () => {
    const hub = read('portals/src/features/integrations/pages/index.tsx')
    expect(hub).not.toMatch(/text-\[10px\]/)
    expect(hub).not.toMatch(/bg-amber-50 text-amber-700/)
  })
})

describe('one spelling and one date format (UX-22)', () => {
  // The words of these screens, comments out. The shared password words are checked in
  // packages/utils/src/password-policy.test.ts.
  const SPELLING_FILES = [
    'packages/ui/src/blocks/profile.tsx',
    'portals/src/features/integrations/components/cron-engine-config-card.tsx',
    'portals/src/features/integrations/pages/index.tsx',
    'hr/src/features/staff/components/registrations-panel.tsx',
  ]

  it.each(SPELLING_FILES)('%s says "email", not "e-mail"', (file) => {
    expect(read(file)).not.toMatch(/[Ee]-mail/)
  })

  // F2a's sheets, converted in the follow-up: the field is "Specialisation" everywhere a person reads it.
  it.each([
    'portals/src/features/specialists/components/add-specialist-sheet.tsx',
    'portals/src/features/specialists/components/edit-specialist-sheet.tsx',
  ])('%s says "Specialisation", not "Specialty"', (file) => {
    const sheet = read(file)
    expect(sheet).toMatch(/htmlFor="(?:sp|ed)-specialty">Specialisation</)
    expect(sheet).toContain('placeholder="Select a specialisation"')
    expect(sheet).not.toMatch(/>Specialty</)
    expect(sheet).not.toContain('Select a specialty')
  })

  it('the specialists analytics column says "Specialisation", as the rest of the app does', () => {
    const analytics = read('portals/src/features/analytics/pages/specialist.tsx')
    expect(analytics).toContain('>Specialisation<')
    expect(analytics).not.toContain('>Specialty<')
  })

  it.each([
    'portals/src/features/crm/pages/holidays.tsx',
    'portals/src/features/crm/components/scheduled-reminders-tab.tsx',
    'portals/src/features/appointments/pages/reminders.tsx',
  ])('%s writes its times through formatDateTime, not its own date-fns format', (file) => {
    const text = read(file)
    expect(text).toContain('formatDateTime')
    expect(text).not.toContain("from 'date-fns'")
    expect(text).not.toMatch(/toLocale(?:Date|Time)?String/)
  })
})

// Task 8.5 (P2-05): a receipt's dates travel as ISO-8601 text and are written by ONE helper. The
// receipts used to carry the server's (or the browser's) locale text and read it back with
// `new Date(text)`, which swaps the day and the month for the 1st-12th and fails from the 13th.
describe('a receipt carries its dates as ISO text and writes them one way (P2-05)', () => {
  const RECEIPT_FILES = [
    'portals/src/shared/utils/receipt.ts',
    'portals/src/features/payments/components/receipt-view-dialog.tsx',
    'portals/src/features/payments/pages/columns.tsx',
  ]
  const LOCALE_DATE = /(?:generatedAt|appointmentDate)\s*[:=][^\n]*toLocale(?:Date|Time)?String/

  it.each(RECEIPT_FILES)('%s builds no generatedAt from toLocale…String', (file) => {
    expect(read(file)).not.toMatch(LOCALE_DATE)
  })

  it.each([
    'portals/src/shared/utils/receipt.ts',
    'portals/src/features/payments/components/receipt-view-dialog.tsx',
  ])('%s takes formatReceiptDate from receipt-display and keeps no copy of its own', (file) => {
    const text = read(file)
    expect(text).toContain('formatReceiptDate')
    expect(text).not.toMatch(/function formatReceiptDate/)
    expect(text).toContain("from '@/shared/utils/receipt-display'")
  })

  it('the scan sees a date built from locale text', () => {
    expect('generatedAt: new Date().toLocaleString(),').toMatch(LOCALE_DATE)
    expect('appointmentDate: x.toLocaleDateString(),').toMatch(LOCALE_DATE)
    expect('let generatedAt = new Date().toLocaleString()').toMatch(LOCALE_DATE)
    expect('generatedAt: new Date(payment.createdAt).toISOString(),').not.toMatch(LOCALE_DATE)
  })
})

describe('the matrix badges read at 4.5:1 (UX-25, F2a’s files, converted in the follow-up)', () => {
  const matrix = read(
    'portals/src/features/access-management/components/role-permission-matrix.tsx'
  )
  const pwa = read('portals/src/features/access-management/pages/pwa-matrix.tsx')

  it('"Follows this matrix" is white on emerald-700 (emerald-600 is 3.77:1)', () => {
    expect(matrix).toContain('bg-emerald-700 hover:bg-emerald-700')
    expect(matrix).not.toContain('emerald-600')
  })

  it.each([
    ['role-permission-matrix', matrix],
    ['pwa-matrix', pwa],
  ])('%s: "Unsaved changes" is amber-700 with a dark variant (amber-600 is 3.19:1)', (_name, text) => {
    expect(text).toContain('text-amber-700 dark:text-amber-400')
    expect(text).not.toContain('text-amber-600')
  })
})

describe('icon buttons are at least 32 px (UX-26)', () => {
  /** The classes of every `size="icon"` button in `text`: the className next to the size, either side. */
  function iconButtonClasses(text: string): string[] {
    const found: string[] = []
    for (const m of text.matchAll(/size="icon"/g)) {
      const at = m.index ?? 0
      const after = text.slice(at, at + 200).match(/className="([^"]*)"/)
      const before = text
        .slice(Math.max(0, at - 200), at)
        .match(/className="([^"]*)"(?![\s\S]*className=)/)
      found.push((after ?? before)?.[1] ?? '')
    }
    return found
  }

  it('the scan sees an icon button’s classes either side of its size', () => {
    expect(iconButtonClasses('<Button size="icon" variant="ghost" className="h-7 w-7">')).toEqual([
      'h-7 w-7',
    ])
    expect(iconButtonClasses('<Button className="h-6 w-6" size="icon">')).toEqual(['h-6 w-6'])
  })

  it.each([
    'portals/src/features/crm/pages/sms-templates.tsx',
    'portals/src/features/appointments/pages/reminders.tsx',
  ])('%s has no icon button of 24 or 28 px', (file) => {
    const classes = iconButtonClasses(read(file))
    expect(classes.length, file).toBeGreaterThan(0)
    for (const c of classes) expect(c, c).not.toMatch(/h-[567](?![-\w.])/)
  })

  it('the table filter button of the Reminders page is 32 px too', () => {
    expect(read('portals/src/features/appointments/pages/reminders.tsx')).toContain('h-8 w-8 p-0')
  })
})
