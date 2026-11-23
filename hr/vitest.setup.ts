// Runs before every HR test file. The Node tests need nothing; a jsdom test (a `.test.tsx` file with
// `// @vitest-environment jsdom`) gets Testing Library's matchers, cleanup and a longer wait.
import { afterEach } from 'vitest'

if (typeof document !== 'undefined') {
  await import('@testing-library/jest-dom/vitest')
  const { configure } = await import('@testing-library/dom')
  const { cleanup } = await import('@testing-library/react')

  // Testing Library waits 1000 ms for a `waitFor` / `findBy*` condition by default. Under a full
  // parallel run a machine that is busy can take longer to render, and the test then fails although
  // the condition would have become true. This only lengthens the wait for something that happens;
  // a passing test does not wait longer.
  configure({ asyncUtilTimeout: 5000 })
  afterEach(() => cleanup())
}
