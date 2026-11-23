/**
 * Guard: the two copies of the role permission matrix say and do the same thing.
 *
 * The matrix screen exists twice — the portal's Access Management and the HR app's — and every
 * change to it is made in both (Task 4.5). The portal's copy is tested by rendering it
 * (role-permission-matrix.test.tsx); the HR app has no DOM tests. So this test reads both files and
 * fails when they drift: the same shared copy from @denel/rbac, the same words on the screen, the
 * same logic behind Save and Return to bundles, and never the retired "inherited" mode (P1-24).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readPortalSource, withoutComments } from './_source-scan'

const PORTAL_PATH = 'features/access-management/components/role-permission-matrix.tsx'
const HR_PATH = resolve(
  __dirname,
  '../../../hr/src/features/access-management/components/role-permission-matrix.tsx'
)

const SCREENS: Record<string, string> = {
  portal: readPortalSource(PORTAL_PATH),
  hr: readFileSync(HR_PATH, 'utf8'),
}

/** `function name(…) { … }` — the whole function, signature and body, as written. */
function functionSource(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`)
  if (start < 0) return `(no function ${name})`
  let parens = 0
  let i = start
  for (; i < source.length; i++) {
    const ch = source[i]
    if (ch === '(') parens++
    else if (ch === ')') parens--
    else if (ch === '{' && parens === 0) break
  }
  let braces = 0
  for (let j = i; j < source.length; j++) {
    if (source[j] === '{') braces++
    else if (source[j] === '}') {
      braces--
      if (braces === 0) return source.slice(start, j + 1)
    }
  }
  return `(unterminated function ${name})`
}

describe('the two matrix screens stay the same', () => {
  it('both ask through the shared confirmations in @denel/rbac', () => {
    for (const [app, source] of Object.entries(SCREENS)) {
      const code = withoutComments(source)
      expect(code, app).toMatch(/from '@denel\/rbac'/)
      expect(code, app).toContain('matrixSaveConfirmation(')
      expect(code, app).toContain('returnToBundlesConfirmation(')
      expect(code, app).toContain('useConfirm()')
    }
  })

  it('both say the same words', () => {
    const words = [
      ' does not use ',
      'It signs in to ',
      'It does not sign in to any app.',
      'Nothing is granted there.',
      'Its apps are fixed.',
      'Turn the app on under Roles to give it access.',
      'Follows its bundles',
      'Follows this matrix',
      'Return to bundles',
      'Unsaved changes',
      'Tick at least one permission, or use Return to bundles.',
      'Tick at least one permission. With nothing ticked, it keeps following its bundles.',
      'aria-live="polite"',
      // The reason a Write box cannot be ticked, written beside it (review M10 c).
      'Read only',
      'Needs Read',
    ]
    for (const [app, source] of Object.entries(SCREENS)) {
      const code = withoutComments(source)
      for (const w of words) expect(code, `${app}: "${w}"`).toContain(w)
    }
  })

  it('the module lists, labels and helpers are the same in both', () => {
    // Everything from "Module grouping" to the editor: the rows each app shows, their labels,
    // the titles, and the helpers that word the explanation and the hint.
    const section = (source: string) => {
      const from = source.indexOf('// ── Module grouping')
      const to = source.indexOf('// ── MatrixEditor')
      return from >= 0 && to > from ? source.slice(from, to) : '(sections not found)'
    }
    expect(section(SCREENS.portal)).not.toBe('(sections not found)')
    expect(section(SCREENS.hr)).toBe(section(SCREENS.portal))
  })

  it('the logic behind the words is written the same way in both', () => {
    const shared = [
      'normaliseMatrixData',
      'noAppExplanation',
      'modeHint',
      'buildGrantMap',
      'collectGrantedPairs',
      'withOtherGroup',
      'toggle',
      'handleSave',
      'handleReturnToBundles',
      // Unsaved ticks are not thrown away by a click on another role's tab (UX-11).
      'handleTabChange',
      'keepEditing',
      'discardAndSwitch',
    ]
    for (const name of shared) {
      const portal = functionSource(SCREENS.portal, name)
      expect(portal, name).not.toMatch(/^\(no function|^\(unterminated/)
      expect(functionSource(SCREENS.hr, name), name).toBe(portal)
    }
  })

  it('both hide the grid and Save for an app the role does not use, and keep the way back', () => {
    const shapes = [
      // No grid, no Save: only the explanation.
      'if (!data.appAccess) {\n    return (',
      '<p>{noAppExplanation(roleName, data)}</p>',
      // Return to bundles only while the role follows a matrix.
      "{data.mode === 'matrix' && (",
      'onClick={handleReturnToBundles}',
      'onClick={handleSave} disabled={saving || !dirty}',
      // The refusal is read out without interrupting.
      '<p role="status" aria-live="polite"',
      '{confirmDialog}',
    ]
    for (const [app, source] of Object.entries(SCREENS)) {
      for (const s of shapes) expect(withoutComments(source), `${app}: ${s}`).toContain(s)
    }
  })

  // UX-11 (fix batch F2a): a click on another role's tab used to drop the ticks that were not saved.
  // Both screens ask first, in the shared words (`discardMatrixChanges`), and arm the browser's
  // leave-page prompt while ticks are unsaved.
  it('both ask before another role’s tab replaces ticks that are not saved, and arm the leave-page prompt', () => {
    const shapes = [
      'onValueChange={handleTabChange}',
      '<ConfirmDiscardDialog',
      'discardMatrixChanges(',
      'onConfirm={discardAndSwitch}',
      'onCancel={keepEditing}',
      'onDirtyChange={setEditorDirty}',
      "window.addEventListener('beforeunload', warn)",
      "window.removeEventListener('beforeunload', warn)",
    ]
    for (const [app, source] of Object.entries(SCREENS)) {
      const code = withoutComments(source)
      for (const s of shapes) expect(code, `${app}: ${s}`).toContain(s)
      // The tabs are never wired straight to the setter again.
      expect(code, app).not.toContain('onValueChange={setActiveRole}')
    }
  })

  // UX-32: the page says a matrix saved on a built-in role does not last.
  it('both say so under the badges, in the one shared sentence', () => {
    for (const [app, source] of Object.entries(SCREENS)) {
      const code = withoutComments(source)
      expect(code, app).toContain('builtInRoleWarning(roleName)')
      expect(code, app).toContain('data.isSystem')
    }
  })

  it("both list every module no group names under 'Other', so nothing a Save sends is off screen", () => {
    const shapes = [
      "{ label: 'Other', modules: other }",
      'withOtherGroup(',
      'humaniseModuleName(mod)',
    ]
    for (const [app, source] of Object.entries(SCREENS)) {
      for (const s of shapes) expect(withoutComments(source), `${app}: ${s}`).toContain(s)
    }
  })

  // Review M13 c: the component bodies differ in how they reach the API, so they are not compared
  // character for character; the calls that carry the rules are counted in both instead. HR's
  // fetchRole dropping normaliseMatrixData, a Save without the loaded mode, or a lost 409 branch
  // shows up here.
  it('the components make the same rule-carrying calls (mode, confirmations, the 409 reload)', () => {
    const KEY_CALLS = [
      'normaliseMatrixData(res.data, roleId, scope)',
      'matrixSaveConfirmation(',
      'returnToBundlesConfirmation(',
      'setRolePermissions(roleId, data.scope, granted, data.mode)',
      "setRolePermissions(roleId, data.scope, [], 'matrix')",
      "res.code === 'ROLE_CHANGED'",
      'MATRIX_ROLE_CHANGED',
      'onSaved()',
      'discardMatrixChanges(',
      'setAskedRole(',
      'onDirtyChange(',
    ]
    const counts = (source: string) => {
      const body = [
        functionSource(source, 'RolePermissionMatrix'),
        functionSource(source, 'MatrixEditor'),
      ].join('\n')
      return Object.fromEntries(KEY_CALLS.map((k) => [k, body.split(k).length - 1]))
    }
    const portal = counts(withoutComments(SCREENS.portal))
    for (const [call, n] of Object.entries(portal)) expect(n, `portal: ${call}`).toBeGreaterThan(0)
    expect(counts(withoutComments(SCREENS.hr))).toEqual(portal)
  })

  it("neither says 'inherited' any more", () => {
    for (const [app, source] of Object.entries(SCREENS)) {
      expect(source, app).not.toMatch(/inherited/i)
    }
  })

  it('neither shows a scope key or "PWA" to the reader', () => {
    for (const [app, source] of Object.entries(SCREENS)) {
      const code = withoutComments(source)
      expect(code, app).not.toMatch(/PWA Permission Matrix|staff PWA|Bundle mode/)
    }
  })
})
