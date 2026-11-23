/**
 * Error text is readable in every app, light and dark (fix batch F2b, UX-25).
 *
 * `--destructive` is a button colour: 3.76:1 on white, 3.5:1 on a dark card. Inline error text in it
 * (12 to 14 px) falls below 4.5:1, the WCAG AA floor for normal text. The shared theme therefore has a
 * separate TEXT token, `--destructive-text` (red-700 in the light theme, red-400 in the dark one),
 * and a utility for it, `text-destructive-text`. `--destructive` itself is NOT changed: it also
 * colours destructive button backgrounds.
 *
 * A test cannot render a page, but the ratio is a function of the token values, so it is computed
 * here from the theme files themselves: if someone lowers a value, this fails. Each app imports
 * base.css (portal, team, patient, hr, reports); hr and reports add dark.css on top.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const THEME = resolve(__dirname, '../../../packages/ui/src/theme')
const BASE = readFileSync(resolve(THEME, 'base.css'), 'utf8')
const DARK = readFileSync(resolve(THEME, 'dark.css'), 'utf8')

/** The `h s% l%` triple a CSS custom property holds, as numbers. */
function hsl(css: string, token: string): [number, number, number] {
  const match = css.match(new RegExp(`--${token}:\\s*([0-9.]+)\\s+([0-9.]+)%\\s+([0-9.]+)%`))
  if (!match) throw new Error(`--${token} is not set in this file`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function rgb([h, s, l]: [number, number, number]): [number, number, number] {
  const sat = s / 100
  const light = l / 100
  const a = sat * Math.min(light, 1 - light)
  const channel = (n: number) => {
    const k = (n + h / 30) % 12
    return light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return [channel(0), channel(8), channel(4)]
}

function luminance(color: [number, number, number]): number {
  const [r, g, b] = rgb(color).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function ratio(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const AA = 4.5

describe('the contrast helper is right (so the checks below mean something)', () => {
  it('white on black is 21:1, and the old error red on white is the 3.76:1 the audit measured', () => {
    expect(ratio([0, 0, 100], [0, 0, 0])).toBeCloseTo(21, 0)
    expect(ratio(hsl(BASE, 'destructive'), hsl(BASE, 'background'))).toBeCloseTo(3.76, 1)
  })
})

describe('error text in the light theme', () => {
  // Read inside each test: a theme without the token fails the test, not the whole file.
  const text = () => hsl(BASE, 'destructive-text')

  it.each(['background', 'card', 'muted'])('is at least 4.5:1 on --%s', (surface) => {
    expect(ratio(text(), hsl(BASE, surface))).toBeGreaterThanOrEqual(AA)
  })

  it('is darker than the button red, which is left alone (it colours button backgrounds)', () => {
    expect(luminance(text())).toBeLessThan(luminance(hsl(BASE, 'destructive')))
    expect(hsl(BASE, 'destructive')).toEqual([0, 84.2, 60.2])
  })
})

describe('error text in the dark theme (HR and reports follow the system setting)', () => {
  const text = () => hsl(DARK, 'destructive-text')

  it.each(['background', 'card', 'muted', 'popover'])('is at least 4.5:1 on --%s', (surface) => {
    expect(ratio(text(), hsl(DARK, surface))).toBeGreaterThanOrEqual(AA)
  })

  it('the dark button red is left alone too', () => {
    expect(hsl(DARK, 'destructive')).toEqual([0, 66, 50])
  })
})

describe('the utility every app gets', () => {
  it('base.css maps the token to a colour, so `text-destructive-text` exists in all five apps', () => {
    expect(BASE).toMatch(/--color-destructive-text:\s*hsl\(var\(--destructive-text\)\)/)
  })

  it('and the five apps import base.css (the one shared entry)', () => {
    for (const app of [
      'portals/src/globals.css',
      'hr/src/globals.css',
      'reports/src/globals.css',
      'team/src/index.css',
      'patient/src/index.css',
    ]) {
      expect(readFileSync(resolve(__dirname, '../../..', app), 'utf8'), app).toContain(
        '@denel/ui/theme/base.css'
      )
    }
  })
})
