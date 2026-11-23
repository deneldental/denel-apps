/**
 * Task 8.16 (P2-39, owner answer 8) — the Framada orthodontic consent form is not shipped with the portal.
 *
 * "Download Template" gave `public/ortho-consent-template.pdf`: a cover reading "FRAMADA DENTAL CLINIC —
 * ORTHODONTIC INFORMED CONSENT FORM" with a model's photo, another clinic's phones, web address and
 * copyright. Its six page files (`public/PDF/cover.pdf`, `1.pdf` to `5.pdf`) are the same form, and
 * everything in `public/` is served from the deployed site whether or not a screen links to it, so
 * removing the button was not enough: they stayed downloadable at `/PDF/cover.pdf`. A legal document a
 * Denel patient would sign must not name another clinic.
 *
 * The Denel form is built later from the wording the owner supplies (Settings → Consent Templates). Until
 * then nothing of the old one is here. The files are read from the disk, not from the source, because
 * the thing guarded is what gets served.
 *
 * TO BE NARROWED, NOT DELETED. The first test below forbids EVERY `.pdf` and every `ortho-consent*` file in
 * both `public/` folders, which is right today and is exactly what the clinic's own consent form will trip
 * the day the owner supplies it and someone drops it in `public/`. When that happens, change the test to
 * name the old Framada files (`ortho-consent-template.pdf`, `ortho-consent-form-template.txt`,
 * `PDF/cover.pdf`, `PDF/1.pdf` to `PDF/5.pdf`) and the word "Framada" in a text file, and let the Denel
 * form through: the point of the guard is that the other clinic's form never comes back, not that no
 * form may ever ship.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The folders whose files the deployed site serves: the portal's, and the reports app's, which held
 * byte-identical copies of the same form (`reports/public/PDF/*` and the text copy: tracked in git, so
 * `reports.deneldental.com/PDF/cover.pdf` was downloadable too until Task 8.16 removed them).
 */
const ROOTS: Array<[label: string, root: string]> = [
  ['portals/public', resolve(__dirname, '../../public')],
  ['reports/public', resolve(__dirname, '../../../reports/public')],
]

/** Every file under `dir`, as a path relative to `root` with forward slashes. */
function filesUnder(root: string, dir: string = root, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) filesUnder(root, full, out)
    else out.push(relative(root, full).split(sep).join('/'))
  }
  return out
}

describe.each(ROOTS)('the old Framada consent form is not shipped: %s', (label, root) => {
  it(`${label} holds no PDF folder and no ortho-consent template`, () => {
    expect(existsSync(join(root, 'PDF'))).toBe(false)

    const files = filesUnder(root)
    // No file of the old form by name (the PDF template and its text copy)...
    expect(files.filter((f) => /(^|\/)ortho-consent/i.test(f))).toEqual([])
    // ...and no PDF at all: the apps serve none from `public/`, so one appearing there is a form
    // that is being shipped without a screen to explain it.
    expect(files.filter((f) => /\.pdf$/i.test(f))).toEqual([])
  })

  it(`no text file under ${label} names Framada`, () => {
    const named = filesUnder(root)
      .filter((f) => /\.(txt|md|json|html?|svg|xml|webmanifest|csv)$|(^|\/)_headers$/i.test(f))
      .filter((f) => /framada/i.test(readFileSync(join(root, f), 'utf8')))

    expect(named).toEqual([])
  })

  it(`the guard can see: ${label} is where the app's static files are`, () => {
    // A path typo above would make both guards pass over an empty folder. The folder holds the app's icons.
    expect(existsSync(root)).toBe(true)
    expect(filesUnder(root)).toContain('favicon.svg')
    expect(filesUnder(root)).toContain('_headers')
  })
})
