/**
 * Task 8.10 (P2-34) — a sidebar link that the page behind it refuses.
 *
 * CRM's "Messaging" was listed for the Receptionist (she holds `messaging:read`, which is all its
 * `hasAccess` asked) while every CRM route sits under `<AdminRoute />`: a click led to "Administrator
 * access only". The framework's flag for exactly this is `adminOnly: true` (it hides the entry from
 * everyone but the administrator, `registry.ts`), and `compliance` and `analytics` already set it.
 *
 * The first test reads the modules' source, so the next module that is wrapped in `<AdminRoute>` and
 * forgets the flag fails here instead of being found by a receptionist. It resolves each sidebar
 * target (`navItems[].to`) to the route that serves it, rather than flagging "the module's file
 * mentions AdminRoute": `finance`, `reports` and `inventory` keep a few admin-only SUB-pages inside a
 * module everyone with the permission uses, and no sidebar link points at those.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { matchPath } from 'react-router-dom'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

const modulesDir = resolve(__dirname, '../../src/app/modules')
const LINE_BREAK = String.fromCharCode(10)

interface RouteEntry {
  /** The route's `path`, or null for a layout route that has none. */
  path: string | null
  /** The route, or a route above it, renders `<AdminRoute>`. */
  adminGuarded: boolean
}

interface ModuleFacts {
  name: string
  adminOnly: boolean
  /** Every `to` under `navItems` (a group's children included). */
  navTargets: string[]
  routes: RouteEntry[]
}

const text = (node: ts.Node) => node.getText()

function stringValue(node: ts.Node | undefined): string | null {
  if (!node) return null
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isJsxExpression(node) && node.expression) return stringValue(node.expression)
  return null
}

/** Does this subtree draw `<AdminRoute …>` anywhere? */
function rendersAdminRoute(node: ts.Node): boolean {
  let found = false
  const visit = (n: ts.Node) => {
    if (found) return
    if (
      (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) &&
      text(n.tagName) === 'AdminRoute'
    ) {
      found = true
      return
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return found
}

function readModule(name: string): ModuleFacts {
  const file = join(modulesDir, `${name}.tsx`)
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  )
  const facts: ModuleFacts = { name, adminOnly: false, navTargets: [], routes: [] }

  const collectNavTargets = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && text(node.name) === 'to') {
      const value = stringValue(node.initializer)
      if (value) facts.navTargets.push(value)
    }
    ts.forEachChild(node, collectNavTargets)
  }

  const collectRoutes = (node: ts.Node, guardedAbove: boolean) => {
    let guarded = guardedAbove
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node
      if (text(opening.tagName) === 'Route') {
        const attributes = opening.attributes.properties.filter(ts.isJsxAttribute)
        const attribute = (attributeName: string) =>
          attributes.find((a) => text(a.name) === attributeName)
        const element = attribute('element')
        guarded = guardedAbove || (element !== undefined && rendersAdminRoute(element))
        facts.routes.push({
          path: stringValue(attribute('path')?.initializer),
          adminGuarded: guarded,
        })
      }
    }
    ts.forEachChild(node, (child) => collectRoutes(child, guarded))
  }

  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node)) {
      const key = text(node.name)
      if (key === 'adminOnly' && node.initializer.kind === ts.SyntaxKind.TrueKeyword) {
        facts.adminOnly = true
      }
      if (key === 'navItems') collectNavTargets(node.initializer)
      if (key === 'routes') collectRoutes(node.initializer, false)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return facts
}

/** The registered modules, named as the registry imports them (importing it would load every page). */
const registry = readFileSync(join(modulesDir, 'registry.ts'), 'utf8')
const registered = [...registry.matchAll(/from '\.\/([a-z-]+)'/g)]
  .map((m) => m[1])
  .filter((name) => name !== 'types')

/** The routes of a module that serve this sidebar target (an exact path first, else a pattern). */
function routesServing(facts: ModuleFacts, target: string): RouteEntry[] {
  const path = target.split(/[?#]/)[0].replace(/\/$/, '') || '/'
  const exact = facts.routes.filter((r) => r.path === path)
  if (exact.length > 0) return exact
  return facts.routes.filter((r) => r.path !== null && matchPath(r.path, path) !== null)
}

describe('modules that are admin-only declare it', () => {
  const modules = registered.map(readModule)

  it('finds the modules and their routes', () => {
    expect(modules.length).toBeGreaterThan(15)
    expect(modules.find((m) => m.name === 'crm')?.navTargets).toEqual(['/crm/messaging'])
    expect(modules.find((m) => m.name === 'crm')?.routes.length).toBeGreaterThan(3)
  })

  it('for each module nav item, if the route that serves its `to` is wrapped in <AdminRoute>, the module declares adminOnly: true', () => {
    const missing: string[] = []
    const unresolved: string[] = []
    const guardedTargets = new Set<string>()
    let scanned = 0
    for (const facts of modules) {
      for (const target of facts.navTargets) {
        scanned += 1
        const serving = routesServing(facts, target)
        // A sidebar link that no route of its own module serves cannot be judged. Name it, rather than
        // skip it: a module with computed routes would otherwise pass without being looked at.
        if (serving.length === 0) {
          unresolved.push(`${facts.name}: ${target}`)
          continue
        }
        if (!serving.every((r) => r.adminGuarded)) continue
        guardedTargets.add(`${facts.name}: ${target}`)
        if (!facts.adminOnly) missing.push(`${facts.name}: ${target}`)
      }
    }

    // The scan is not vacuous: it read a sensible number of sidebar links (a floor, so a new module only
    // adds to it) and it sees the three modules that are administrative by nature (a fourth only adds)…
    expect(scanned).toBeGreaterThanOrEqual(15)
    expect([...guardedTargets]).toEqual(
      expect.arrayContaining([
        'analytics: /analytics/overview',
        'compliance: /compliance',
        'crm: /crm/messaging',
      ])
    )
    // …every link was served by a route the scan could read (the failure names the `to`)…
    expect(unresolved, 'sidebar links that no route of their module serves').toEqual([])
    // …and every guarded one says so.
    expect(missing).toEqual([])
  })

  it('does not flag a module whose admin-only routes are sub-pages no sidebar link points at', () => {
    for (const name of ['finance', 'reports', 'inventory']) {
      const facts = modules.find((m) => m.name === name)
      expect(
        facts?.routes.some((r) => r.adminGuarded),
        `${name} keeps admin-only sub-pages`
      ).toBe(true)
      expect(facts?.adminOnly, `${name} is used by everyone who holds its permission`).toBe(false)
      for (const target of facts?.navTargets ?? []) {
        expect(routesServing(facts as ModuleFacts, target).every((r) => r.adminGuarded)).toBe(false)
      }
    }
  })
})

describe('getAllNavItems', () => {
  it('getAllNavItems: reception does not get CRM', async () => {
    // The registry imports every module and every module its pages (some 30 s and a great deal of memory
    // in one test file). Only CRM's own entry is under test, so every OTHER module is a stand-in that
    // offers no links; the registry, its filter and CRM's module are the real ones.
    const others = registered.filter((name) => name !== 'crm')
    vi.resetModules()
    for (const name of others) {
      // `import { crmModule } from './crm'`: the name between the braces of the registry's own import line.
      const line = registry.split(LINE_BREAK).find((l) => l.includes(`from './${name}'`)) ?? ''
      const exportName = line.slice(line.indexOf('{') + 1, line.indexOf('}')).trim()
      vi.doMock(`@/app/modules/${name}`, () => ({
        [exportName]: { id: name, label: name, order: 50, routes: [], navItems: [] },
      }))
    }
    try {
      const { getAllNavItems } = await import('@/app/modules/registry')
      const grants = [
        'dashboard:read',
        'patients:read',
        'appointments:read',
        'appointments:create',
        'messaging:read',
        'messaging:create',
        'compliance:read',
        'payments:read',
      ]
      const can = (module: string, action: string) => grants.includes(`${module}:${action}`)

      const reception = getAllNavItems(
        new Set(),
        ['dashboard', 'patients', 'appointments', 'messaging', 'compliance', 'payments'],
        'receptionist',
        can
      )
      // She holds the permission and the route guard would let her stay on the page: only the module's
      // own flag keeps a link to an administrators-only page off her sidebar.
      expect(reception.map((item) => item.label)).not.toContain('Messaging')
      expect(reception.map((item) => item.to)).not.toContain('/crm/messaging')

      // The administrator (no module list: the bypass the registry uses for them) keeps it.
      const admin = getAllNavItems(new Set(), null, 'admin')
      expect(admin.map((item) => item.label)).toContain('Messaging')
    } finally {
      for (const name of others) vi.doUnmock(`@/app/modules/${name}`)
      vi.resetModules()
    }
  }, 120_000)
})
