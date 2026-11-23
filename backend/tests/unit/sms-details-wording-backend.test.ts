/**
 * The sentences the backend serves to the reminder and template screens never say a detail is "in
 * braces" (in a dental clinic braces are on teeth), nor call it a "placeholder" or a "tag" (batch B2,
 * phase 2, UX-19). The idea is called a "detail", and what the patient would get is the detail
 * "typed out as it is".
 *
 * The portal has the same guard over its own screens (portals/tests/unit/sms-wording-guard.test.ts);
 * this one reads the strings the SERVER sends, which a screen shows as they are (a toast, the notice
 * under the template editor). Code names are fine where they are not words a person reads, so the
 * check is on the quoted strings of the files that answer these screens, never on identifiers
 * (`bracedList`) or comments.
 */
import { join, relative, sep } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { itOrThem, seenAsTyped, typedOutAsItIs } from '../../src/lib/sms-details-copy'
import { quotedStrings } from './_quoted-strings'
import { BACKEND_SRC } from './_source-scan'

/** The words that must not reach a person: braces, placeholders, tags. */
const FORBIDDEN = /\bbraces?\b|\bplaceholders?\b|\btags?\b/i

/** The files whose strings answer the reminder, template, recare and scheduled-reminder screens. */
const FILES = [
  'routes/reminder-templates.ts',
  'routes/appointment-type-reminders.ts',
  'lib/reminder-text-check.ts',
  'lib/reminder-stages.ts',
  'lib/sms-details-copy.ts',
]

describe('the words for a detail a message cannot fill', () => {
  it('speaks of one detail in the singular and of several in the plural', () => {
    expect(itOrThem(['url'])).toBe('it')
    expect(itOrThem(['date', 'time'])).toBe('them')
    expect(typedOutAsItIs(['url'])).toBe('typed out as it is')
    expect(typedOutAsItIs(['date', 'time'])).toBe('typed out as they are')
  })

  it('names the detail, as typed, and says what the patient would see', () => {
    expect(seenAsTyped(['url'])).toBe('{url} typed out as it is')
    expect(seenAsTyped(['doctor', 'url'])).toBe('{doctor} and {url} typed out as they are')
    expect(seenAsTyped(['name', 'doctor', 'url'])).toBe(
      '{name}, {doctor} and {url} typed out as they are'
    )
  })

  it('never says braces', () => {
    for (const names of [['url'], ['a', 'b']]) {
      expect(seenAsTyped(names)).not.toMatch(FORBIDDEN)
      expect(typedOutAsItIs(names)).not.toMatch(FORBIDDEN)
    }
  })
})

describe('the strings the reminder and template routes send', () => {
  it('the scanner reads strings and ignores comments (so it cannot go blind or cry wolf)', () => {
    expect(
      quotedStrings(join(BACKEND_SRC, 'routes', 'reminder-templates.ts')).length
    ).toBeGreaterThan(10)

    const probe = ts.createSourceFile(
      'probe.ts',
      [
        '// the patient gets it in braces',
        "const a = 'the patient gets it in braces'",
        "const b = 'typed out as it is'",
        '/* placeholders */',
      ].join(String.fromCharCode(10)),
      ts.ScriptTarget.Latest,
      true
    )
    const found: string[] = []
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node)) found.push(node.text)
      ts.forEachChild(node, visit)
    }
    visit(probe)
    expect(found.filter((s) => FORBIDDEN.test(s))).toEqual(['the patient gets it in braces'])
  })

  it('the pattern catches the words it is for, and none of the ones the screens use', () => {
    for (const bad of ['in braces', 'with braces', 'the placeholders', 'a placeholder', 'tags']) {
      expect(FORBIDDEN.test(bad), bad).toBe(true)
    }
    for (const good of [
      'typed out as it is',
      'use only the details this message can fill',
      'a detail this text can use',
    ]) {
      expect(FORBIDDEN.test(good), good).toBe(false)
    }
  })

  it.each(FILES)('%s: no quoted string says braces, placeholders or tags', (path) => {
    const file = join(BACKEND_SRC, ...path.split('/'))
    const offenders = quotedStrings(file)
      .filter((s) => FORBIDDEN.test(s.text))
      .map((s) => `${relative(BACKEND_SRC, file).split(sep).join('/')}:${s.line}  ${s.text}`)

    expect(offenders).toEqual([])
  })
})
