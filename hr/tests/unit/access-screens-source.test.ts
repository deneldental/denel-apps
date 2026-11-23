/**
 * Guard: the HR app's access screens use the shared words (fix batch F2a, UX-10, UX-15, UX-21,
 * UX-23).
 *
 * The HR app has no DOM tests, so this reads the screens' source — with the comments taken out — and
 * makes sure they take their words from `@denel/rbac` (the same copy the portal reads) instead of
 * printing keys and ids: an app is "Team app", never "pwa" or "PWA"; a permission is "Financial
 * Records · View", never `financial_records` / `read`; a login that cannot sign in is "deactivated",
 * never "suspended"; an Administrator is "not checked", never "bypassed". Offboard asks the one shared
 * decision, `offboardRule`.
 */
import { describe, expect, it } from 'vitest'
import { readHrCode as code } from './_source'

const ROLES = code('features/access-management/pages/roles.tsx')
const BUNDLES = code('features/access-management/pages/bundles.tsx')
const OVERVIEW = code('features/access-management/pages/index.tsx')
const TAB = code('features/staff/components/permissions-tab.tsx')
const SHEET = code('features/staff/components/edit-access-sheet.tsx')
const ROLE_ACCESS = code('features/staff/role-access.ts')

describe('an app is named once, by appScopeLabel (UX-10)', () => {
  it('the Roles screen takes its check boxes from APP_SCOPE_OPTIONS and names every badge', () => {
    expect(ROLES).toContain('APP_SCOPE_OPTIONS.map(')
    expect(ROLES).toContain('appScopeLabel(')
    // The screen no longer keeps its own list of apps and labels.
    expect(ROLES).not.toContain('const SCOPES')
    expect(ROLES).not.toContain('Portal (management)')
  })

  it('the Bundles screen takes its select from BUNDLE_SCOPE_OPTIONS and names every badge', () => {
    expect(BUNDLES).toContain('BUNDLE_SCOPE_OPTIONS.map(')
    expect(BUNDLES).toContain('appScopeLabel(')
    expect(BUNDLES).not.toContain('SCOPE_OPTIONS: BundleScope[]')
  })

  it('Edit access names the app of each bundle', () => {
    expect(SHEET).toContain('appScopeLabel(')
  })

  it('none of them prints a key, or talks about scopes', () => {
    for (const [name, source] of [
      ['roles', ROLES],
      ['bundles', BUNDLES],
      ['edit access', SHEET],
      ['overview', OVERVIEW],
    ] as const) {
      // {scope}, {s}, {b.scope}, {r.scopes}… as the child of an element.
      expect(source, `${name}: a raw key between tags`).not.toMatch(
        />\s*\{\s*(?:[A-Za-z_$][\w$]*\??\.)*(?:scope|s|sc)\s*\}\s*</
      )
      expect(source, `${name}: the word`).not.toMatch(/interface scopes|slug-locked|no scopes/i)
    }
    // The badge shows the name as it is written, not a key dressed up by CSS.
    expect(ROLES).not.toMatch(/<TagBadge[^>]*\b(?:uppercase|capitalize)\b/)
    expect(BUNDLES).not.toMatch(/<TagBadge[^>]*\buppercase\b/)
    expect(SHEET).not.toMatch(/<TagBadge label=\{b\.scope\}[^>]*\bcapitalize\b/)
  })

  it('says "Apps this role can sign in to" and "No apps"', () => {
    expect(ROLES).toContain('Apps this role can sign in to')
    expect(ROLES).toContain('No apps')
    expect(OVERVIEW).not.toMatch(/Scopes \+ bundles|scopes & bundles/i)
  })
})

// The server refuses to change a built-in role's apps ("System role scopes cannot be modified"), and
// seed-rbac sets them again on every deploy. The sheet used to offer the boxes anyway: a save of the
// bundles then failed on the apps with a toast, after the bundles had already been saved.
describe('a built-in role keeps its apps (UX-10)', () => {
  it('the Roles sheet switches the boxes off for a built-in role, says why, and does not send them', () => {
    // Printed as text (the import line alone would not do).
    expect(ROLES).toContain('{BUILT_IN_ROLE_APPS_NOTE}')
    expect(ROLES).toMatch(/disabled=\{detail\.isSystem\}/)
    expect(ROLES).toMatch(/\.\.\.\(!detail\.isSystem\s*\?\s*\[\s*setRoleScopes\(/)
    expect(ROLES).not.toContain('You can still adjust its apps')
  })
})

describe('Offboard asks the shared decision (UX-15)', () => {
  it('the tab takes offboardRule from @denel/rbac, and role-access.ts no longer defines it', () => {
    expect(TAB).toMatch(/import \{[^}]*\boffboardRule\b[^}]*\} from '@denel\/rbac'/)
    expect(TAB).toContain('offboardRule(')
    expect(ROLE_ACCESS).not.toContain('function offboardRule')
  })
})

describe('one vocabulary: deactivated, offboarded (UX-21)', () => {
  it.each([
    ['the Access tab', TAB],
    ['the role decisions', ROLE_ACCESS],
    ['Edit access', SHEET],
    ['the overview', OVERVIEW],
  ] as const)('%s never says suspended, banned or bans in text a person reads', (_name, source) => {
    // A word that is not part of an identifier, a property or a quoted API value.
    const words = source.match(/(?<![\w$.'"`])(?:suspend\w*|banned|bans?)\b/gi) ?? []
    expect(words).toEqual([])
  })

  it('the tab says the login is deactivated', () => {
    expect(TAB).toContain('Their login is deactivated, so they cannot sign in.')
  })
})

describe('what a person can do is in the clinic’s words (UX-23)', () => {
  it('the Access tab prints module names and action words, and says an Administrator is not checked', () => {
    expect(TAB).toContain('humaniseModuleName(')
    expect(TAB).toContain('describeActions(')
    expect(TAB).toContain('{ADMINISTRATOR_NOT_CHECKED}')
    expect(TAB).not.toMatch(/Admin bypass|Effective permission matrix|per-user grants/i)
    // The module id is never the text of a line any more.
    expect(TAB).not.toMatch(/<p className="text-xs font-medium">\{module\}<\/p>/)
  })

  it('"Who can do this?" names the modules, the actions and the roles, and an Administrator is not checked', () => {
    expect(OVERVIEW).toContain('humaniseModuleName(')
    expect(OVERVIEW).toContain('humaniseActionName(')
    expect(OVERVIEW).toContain('roleLabel(')
    expect(OVERVIEW).toContain('{ADMINISTRATOR_NOT_CHECKED}')
    expect(OVERVIEW).not.toMatch(/viaRoles\.join/)
    // "bypass" as a word a person reads, not the API's `adminBypass` field.
    expect(OVERVIEW).not.toMatch(/(?<![\w$.])bypass/i)
  })

  it('Edit access says "Where they can sign in" and "Extra access for this person (bundles)"', () => {
    expect(SHEET).toContain('Where they can sign in')
    expect(SHEET).toContain('Extra access for this person (bundles)')
    expect(SHEET).not.toMatch(/Surface access|Granular access|per-user bundles/i)
    // The summary card above the sheet speaks the same way (found in the 2026-11-09 re-check).
    expect(code('features/staff/pages/detail.tsx')).not.toMatch(/surface access/i)
  })
})

describe('Edit access shows a role only an administrator may change as it is (S1 follow-up)', () => {
  it('asks roleControlFor with the role the login is judged by, and prints the server’s sentence', () => {
    expect(SHEET).toMatch(/roleControlFor\(\s*[^)]*staff\.loginRole/)
    // Printed as text (the import line alone would not do).
    expect(SHEET).toContain('{ROLE_DELEGATION_REFUSAL}')
    expect(SHEET).toContain('roleControl.why')
  })
})
