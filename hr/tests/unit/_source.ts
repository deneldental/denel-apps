/**
 * How the HR app's source-reading tests read a file (T1 / 6-6). Not a test itself.
 *
 * They used to assert on the raw text of a component (`expect(SRC).toContain('…')`), which passes
 * when the string sits in a comment or in a dead branch's comment. They read the file's CODE now,
 * through the real scanner the portal's guard tests use (`portals/tests/unit/_source-scan.ts`:
 * strings, template literals, JSX text and regular expressions are code, so `accept="image/*"` or
 * `https://…` start no comment, and a real comment is taken out wherever it stands).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { withoutComments } from '../../../portals/tests/unit/_source-scan'

export { withoutComments }

/** `hr/src`, wherever the tests are run from. */
export const HR_SRC = resolve(__dirname, '../../src')

/** A file of the HR app (path relative to `hr/src`), read without its comments. */
export function readHrCode(relativePath: string): string {
  return withoutComments(readFileSync(resolve(HR_SRC, relativePath), 'utf8'))
}
