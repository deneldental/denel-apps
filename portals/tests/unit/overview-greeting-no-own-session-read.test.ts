/**
 * The three Overview screens take the person's name from `useSessionUser`, never from a session read of their
 * own (the repeated session check, found 2026-12-11).
 *
 * The administrator's, the receptionist's and the doctor's Overview each carried a copy of the same effect:
 * `authClient.getSession().then(...)` to find the name for "Welcome back, Ama". Behaviour is pinned in
 * `session-user-held-by-layout.test.tsx` for the doctor's; this reads the sources (the real scanner,
 * comments out) so the other two cannot keep, or get back, a copy that asks the server again.
 */
import { describe, expect, it } from 'vitest'
import { readPortalSource, withoutComments } from './_source-scan'

const OVERVIEW_SCREENS = [
  'features/dashboard/components/dashboard-content.tsx',
  'features/dashboard/components/receptionist-dashboard-content.tsx',
  'features/dashboard/components/doctor-dashboard-content.tsx',
]

/** The two screens that open the daily report sheet, which names who submits it. */
const SUBMITS_REPORTS = OVERVIEW_SCREENS.filter((file) => !file.includes('doctor'))

describe.each(OVERVIEW_SCREENS)('%s', (file) => {
  const code = withoutComments(readPortalSource(file))

  it('takes the person from useSessionUser', () => {
    expect(code).toContain("from '@/lib/session-user-context'")
    expect(code).toMatch(/useSessionUser\(\)/)
  })

  it('writes the greeting name with the one rule for it', () => {
    expect(code).toMatch(/greetingNameOf\(/)
  })

  it.runIf(SUBMITS_REPORTS.includes(file))(
    'names the report author with the one rule for it',
    () => {
      expect(code).toMatch(/reportAuthorOf\(/)
    }
  )

  it('does not read the session itself', () => {
    expect(code).not.toMatch(/getSession/)
    expect(code).not.toContain("from '@/lib/auth-client'")
  })
})
