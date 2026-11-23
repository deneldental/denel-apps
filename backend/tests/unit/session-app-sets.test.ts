/**
 * One list of the apps a session can belong to (T1 / A4-9).
 *
 * The backend stamps each new session with its app (`SESSION_APPS`, lib/session-app.ts); the staff
 * page and My profile name the app on a badge (`APP_LABELS`, @denel/utils). A sixth app added to
 * one and not the other would be stored and then shown as "App not recorded". The HR app used to
 * declare the union a third time; it imports it now.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { APP_LABELS, appLabel } from '@denel/utils'
import { describe, expect, it } from 'vitest'
import { isSessionApp, SESSION_APPS } from '../../src/lib/session-app'
import { withoutComments } from './_source-scan'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

describe('the apps a session can belong to', () => {
  it('SESSION_APPS (the backend) and the keys of APP_LABELS (the badges) are the same set', () => {
    expect([...SESSION_APPS].sort()).toEqual(Object.keys(APP_LABELS).sort())
  })

  it('there are some (this cannot go blind)', () => {
    expect(SESSION_APPS.length).toBeGreaterThanOrEqual(5)
    expect(SESSION_APPS).toContain('pwa')
  })

  it('every app the backend stores has a name on a badge, never "App not recorded"', () => {
    for (const app of SESSION_APPS) {
      expect(isSessionApp(app), app).toBe(true)
      expect(appLabel(app), app).not.toBe('App not recorded')
      expect(appLabel(app), app).toBe(APP_LABELS[app])
    }
  })

  it('a name that is no app stays "App not recorded", the backend refuses it too, and so does a name every object inherits', () => {
    for (const other of ['kiosk', 'constructor', '', null, undefined]) {
      expect(isSessionApp(other)).toBe(false)
      expect(appLabel(other as never)).toBe('App not recorded')
    }
  })
})

describe('no screen declares the list again', () => {
  function sources(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist') continue
      const full = join(dir, name)
      if (statSync(full).isDirectory()) sources(full, out)
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full)
    }
    return out
  }

  it('the HR app, the portal and the Team app import SessionApp; none writes the union out', () => {
    const files = ['hr', 'portals', 'team'].flatMap((app) => sources(join(ROOT, app, 'src')))
    expect(files.length).toBeGreaterThan(300)

    const declared = files.filter((file) => {
      const code = withoutComments(readFileSync(file, 'utf8'))
      // `type SessionApp = …`, or the five keys written as a union of quoted names.
      return (
        /\btype\s+SessionApp\b\s*=/.test(code) ||
        /'portal'\s*\|\s*'hr'\s*\|\s*'reports'\s*\|\s*'patient'\s*\|\s*'pwa'/.test(code)
      )
    })

    expect(declared.map((f) => f.slice(ROOT.length + 1))).toEqual([])
  })
})
