/**
 * The HR app's source-reading tests read CODE, not text (T1 / 6-6, `_source.ts`).
 *
 * `expect(SRC).toContain('…')` on a raw file is satisfied by a comment that quotes the string, and a
 * hand-made comment stripper is fooled by `accept="image/*"`. These cases pin what the shared
 * reader does, so the guards built on it cannot be satisfied by a comment or hidden by a string.
 */
import { describe, expect, it } from 'vitest'
import { HR_SRC, readHrCode, withoutComments } from './_source'

describe('what the guards see of a source', () => {
  it('a string that only a comment holds is not there', () => {
    const source = [
      '// const rules = signOutRules(viewer)',
      '/* const action = rowAction(s, rules) */',
      '{/* <Button>Sign out</Button> */}',
      'const live = 1',
    ].join('\n')

    const code = withoutComments(source)

    expect(code).not.toContain('signOutRules(')
    expect(code).not.toContain('rowAction(')
    expect(code).not.toContain('Sign out')
    expect(code).toContain('const live = 1')
  })

  it('a trailing comment after code is not code, and the code before it stays', () => {
    const code = withoutComments('const rules = askRules() // signOutRules(viewer)')

    expect(code).toContain('askRules()')
    expect(code).not.toContain('signOutRules')
  })

  it('"/*" and "//" inside a string or JSX text start no comment, so what follows is still seen', () => {
    const source = [
      '<input accept="image/*" />',
      "const url = 'https://example.test/a'",
      'const after = signOutRules(viewer)',
    ].join('\n')

    const code = withoutComments(source)

    expect(code).toContain('accept="image/*"')
    expect(code).toContain('https://example.test/a')
    expect(code).toContain('signOutRules(viewer)')
  })

  it('reads a real screen of the app, with its code and without its comments', () => {
    const code = readHrCode('features/staff/components/staff-sessions-tab.tsx')

    expect(HR_SRC.replace(/\\/g, '/')).toMatch(/\/hr\/src$/)
    expect(code).toContain('signOutRules(')
    // The file opens with a block comment that names the tab's rules; none of it is left.
    expect(code.trimStart().startsWith('/*')).toBe(false)
    expect(code).not.toMatch(/^\s*\/\//m)
  })
})
