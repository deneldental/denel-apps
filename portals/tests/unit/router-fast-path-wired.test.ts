/**
 * The router puts `SignedOutFastPath` in front of the route guard (the first-visit wait, 2026-12-11).
 *
 * The wrapper's behaviour is pinned in `signed-out-fast-path.test.tsx`, but a perfectly working wrapper that
 * the router does not use saves nobody a second. Rendering the whole router for this would load every module
 * of the portal, so this reads the router's source (the real scanner, comments out) and checks the one fact:
 * the element of the route that holds the module registry's routes is the guard, inside the wrapper. It also
 * checks that nothing else mounts the guard as a layout, so a second protected tree added later cannot skip
 * the wrapper unnoticed.
 */
import { describe, expect, it } from 'vitest'
import { portalSourceFiles, readPortalSource, withoutComments } from './_source-scan'

const router = withoutComments(readPortalSource('app/router.tsx'))

describe('the protected route tree', () => {
  it('is the registry routes under the guard, inside SignedOutFastPath', () => {
    expect(router).toMatch(
      /element=\{\s*<SignedOutFastPath>\s*<DashboardLayout>\s*<Outlet \/>\s*<\/DashboardLayout>\s*<\/SignedOutFastPath>\s*\}\s*>\s*\{getAllRoutes\(\)\}/
    )
  })

  it('imports the wrapper from its own module', () => {
    expect(router).toContain(
      "import SignedOutFastPath from '@/features/auth/guards/signed-out-fast-path'"
    )
  })

  it('is the only place the guard is mounted as a layout', () => {
    const mounts = portalSourceFiles().filter((file) => {
      const raw = readPortalSource(file)
      // Cheap first: the comment scanner reads a file character by character, and running it over every file of
      // the portal took longer than the test's 30 s when the machine was busy (a full-suite style run timed it
      // out). Only a file that names the guard's tag at all needs it, to tell a mount from a comment.
      return raw.includes('<DashboardLayout') && /<DashboardLayout[\s>]/.test(withoutComments(raw))
    })

    expect(mounts).toEqual(['app/router.tsx'])
  })
})
