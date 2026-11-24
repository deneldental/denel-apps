/**
 * P2-149 (addendum) — an icon-only "more" menu button has a name.
 *
 * Twenty-one buttons open a row menu behind a "…" icon (`MoreHorizontal`, `MoreVertical`, `Ellipsis`,
 * `EllipsisVertical`). Sixteen are named (`aria-label`, or an `sr-only` span holding "Open menu"); five were
 * not (the row menus of Services, Financial Records twice, the Recare list and the kiosk operators), so a
 * screen reader said just "button". This reads every file of the portal with the real scanner
 * (`_source-scan.ts`: comments out, strings and templates kept, so a button named in a comment is not named)
 * and fails, naming the file and the button, for a "more" icon inside a `<Button>` / `<button>` that has no
 * `aria-label` (or `aria-labelledby`), no `sr-only` text and no visible text of its own.
 *
 * A button's opening tag is found by walking its attributes, never by the first `>`: an attribute such as
 * `onClick={(e) => e.stopPropagation()}` holds one. A `title` alone is not a name here (the addendum's rule).
 * The scan proves itself on samples first, so it cannot go blind.
 *
 * Two ways the scan could still look away, both closed (Task 8.20-C, the review's M1 and M2):
 *  - an icon whose button the scan could not read used to be skipped without a word, and an unnamed button
 *    passed. The scan now says how many icons it found a button for (`owned`), and the portal test fails
 *    unless that is every icon, bar the ones an explicit, commented list names;
 *  - the same icons are exported under other spellings (`MoreHorizontalIcon`, `LucideMoreHorizontal`) and an
 *    import can give one a local name of its own (`import { MoreHorizontal as Dots }`): the scan reads each
 *    file's imports and knows all of them.
 *
 * And three forms of import, closed in fix round 1 (the review's m5): a local name with a `$` in it (matched
 * as a name, not as a pattern), a default import before the braces (`import Icon, { ... }`) and a namespace
 * import (`import * as Icons`, then `<Icons.MoreHorizontal />`).
 */
import { describe, expect, it } from 'vitest'
import { portalSourceFiles, readPortalSource, withoutComments } from './_source-scan'

/** The "more" icons of lucide-react. Each is also exported as `<Name>Icon` and as `Lucide<Name>`. */
const ICON_BASE_NAMES = ['MoreHorizontal', 'MoreVertical', 'EllipsisVertical', 'Ellipsis']
const ICON_SPELLINGS = new Set(
  ICON_BASE_NAMES.flatMap((name) => [name, `${name}Icon`, `Lucide${name}`])
)

/**
 * The names a file draws a "more" icon under: lucide's own spellings, and every name one of its imports gives
 * them. `import { MoreHorizontal as Dots } from 'lucide-react'` makes `Dots` a "more" icon (a default import
 * may come before the braces: `import Icon, { MoreHorizontal as Dots }`), and `import * as Icons from
 * 'lucide-react'` makes `Icons.MoreHorizontal` (and the other spellings) one. Code is already without
 * comments, so an import in a comment gives nothing.
 */
function iconNamesIn(code: string): Set<string> {
  const names = new Set(ICON_SPELLINGS)
  for (const match of code.matchAll(
    /import\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"][^'"]+['"]/g
  )) {
    for (const specifier of match[1].split(',')) {
      const [imported, local] = specifier
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)
      if (local && ICON_SPELLINGS.has(imported.trim())) names.add(local.trim())
    }
  }
  for (const match of code.matchAll(
    /import\s+(?:[\w$]+\s*,\s*)?\*\s+as\s+([\w$]+)\s+from\s*['"][^'"]+['"]/g
  )) {
    for (const spelling of ICON_SPELLINGS) names.add(`${match[1]}.${spelling}`)
  }
  return names
}

/**
 * A pattern that matches `name` and nothing else. A name an import gives can hold `$` (legal in an
 * identifier, and "the end" in a pattern) and a namespace member is written with a `.` ("any character"): each
 * is put in a character class. They are the only characters an identifier or a member path can hold that a
 * pattern reads as more than itself.
 */
const exactly = (name: string) => name.split('$').join('[$]').split('.').join('[.]')

/** A tag name ends where a longer name would go on (`<MoreIcon` is not `<More`, `<Button.Group` is not `<Button`). */
const NOT_A_LONGER_NAME = String.raw`(?![\w$.:-])`

/** Every opening or closing tag of a button, and every opening tag of a "more" icon, under the names given. */
const tagsFor = (iconNames: Set<string>) =>
  new RegExp(
    `<(/?)(Button|button|${[...iconNames].map(exactly).join('|')})${NOT_A_LONGER_NAME}`,
    'g'
  )

// ── Reading a tag ───────────────────────────────────────────────────────────────────────────────

/** Just after the string that opens at `at` (a quote), in code: escapes count, a line break ends it. */
function endOfString(code: string, at: number): number {
  for (let i = at + 1; i < code.length; i++) {
    if (code[i] === '\\') i++
    else if (code[i] === code[at]) return i + 1
    else if (code[i] === '\n') return i
  }
  return code.length
}

/** Just after the template literal that opens at `at`, its `${…}` holes read as code. */
function endOfTemplate(code: string, at: number): number {
  for (let i = at + 1; i < code.length; i++) {
    if (code[i] === '\\') i++
    else if (code[i] === '`') return i + 1
    else if (code[i] === '$' && code[i + 1] === '{') i = endOfBraces(code, i + 1) - 1
  }
  return code.length
}

/** Just after the `}` that closes the `{` at `at`; strings and templates inside do not count. */
function endOfBraces(code: string, at: number): number {
  let depth = 0
  let i = at
  while (i < code.length) {
    const ch = code[i]
    if (ch === "'" || ch === '"') i = endOfString(code, i)
    else if (ch === '`') i = endOfTemplate(code, i)
    else {
      if (ch === '{') depth++
      else if (ch === '}' && --depth === 0) return i + 1
      i++
    }
  }
  return code.length
}

/**
 * Where the tag whose name ends at `from` ends (just after its `>`), and whether it closes itself. Strings
 * and `{…}` are skipped whole, so the `>` of an arrow function inside an attribute is not the tag's end.
 */
function tagEnd(code: string, from: number): { end: number; selfClosing: boolean } | null {
  let i = from
  while (i < code.length) {
    const ch = code[i]
    if (ch === '>') return { end: i + 1, selfClosing: code[i - 1] === '/' }
    if (ch === '"' || ch === "'") {
      const close = code.indexOf(ch, i + 1)
      i = close === -1 ? code.length : close + 1
    } else if (ch === '{') i = endOfBraces(code, i)
    else i++
  }
  return null
}

/** The attributes of a tag, by name, with the text of their value (a string's content, or a `{…}`'s). */
function attributesOf(attrs: string): Map<string, string> {
  const found = new Map<string, string>()
  let i = 0
  while (i < attrs.length) {
    if (/\s/.test(attrs[i])) {
      i++
    } else if (attrs[i] === '{') {
      i = endOfBraces(attrs, i) // a spread, `{...props}`: nothing this scan can name
    } else {
      const name = /^[\w$:.-]+/.exec(attrs.slice(i))?.[0]
      if (!name) {
        i++
        continue
      }
      i += name.length
      while (i < attrs.length && /\s/.test(attrs[i])) i++
      if (attrs[i] !== '=') {
        found.set(name, 'true')
        continue
      }
      i++
      while (i < attrs.length && /\s/.test(attrs[i])) i++
      if (attrs[i] === '"' || attrs[i] === "'") {
        const close = attrs.indexOf(attrs[i], i + 1)
        const end = close === -1 ? attrs.length : close
        found.set(name, attrs.slice(i + 1, end))
        i = end + 1
      } else if (attrs[i] === '{') {
        const end = endOfBraces(attrs, i)
        found.set(name, attrs.slice(i + 1, end - 1).trim())
        i = end
      }
    }
  }
  return found
}

/** A value that says nothing: empty, spaces, or an empty string literal in braces. */
const isEmptyValue = (value: string) => /^(['"`]?)\s*\1$/.test(value.trim())

/** `{label}`, `{item.name}`, `{'More'}`: an expression that is text. A condition, a call or an element is not. */
function isTextExpression(expression: string): boolean {
  if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(expression)) return true
  return /^(['"`])[\s\S]*\1$/.test(expression) && /[\p{L}\p{N}]/u.test(expression)
}

/** Does what sits between a button's tags show or hold words (an `sr-only` span's text included)? */
function hasText(inner: string): boolean {
  let text = ''
  let i = 0
  while (i < inner.length) {
    const ch = inner[i]
    // A tag starts with a letter, `_` or `$` (a name an import gave an icon can start with either), or `/`.
    if (ch === '<' && /[A-Za-z_$/]/.test(inner[i + 1] ?? '')) {
      i = tagEnd(inner, i + 1)?.end ?? inner.length
    } else if (ch === '{') {
      const end = endOfBraces(inner, i)
      if (isTextExpression(inner.slice(i + 1, end - 1).trim())) text += ' text '
      i = end
    } else {
      text += ch
      i++
    }
  }
  return /[\p{L}\p{N}]/u.test(text.replace(/&[a-z]+;|&#[0-9]+;/gi, ''))
}

// ── Finding the buttons ──────────────────────────────────────────────────────────────────────────

interface ButtonElement {
  /** The `<` of its opening tag. */
  start: number
  /** Just after its opening tag. */
  openEnd: number
  /** The opening tag's attributes, as written. */
  attrs: string
  /** What lies between its tags (empty when it closes itself). */
  inner: string
  /** Just after the element. */
  end: number
}

function buttonsAndIcons(code: string): { buttons: ButtonElement[]; icons: number[] } {
  const buttons: ButtonElement[] = []
  const icons: number[] = []
  const open: Array<{ name: string; start: number; openEnd: number; attrs: string }> = []
  const iconNames = iconNamesIn(code)
  for (const match of code.matchAll(tagsFor(iconNames))) {
    const closing = match[1] === '/'
    const name = match[2]
    const start = match.index
    const nameEnd = start + match[0].length
    if (iconNames.has(name)) {
      if (!closing) icons.push(start)
    } else if (closing) {
      const at = open.map((o) => o.name).lastIndexOf(name)
      if (at === -1) continue
      const [opened] = open.splice(at, 1)
      const end = code.indexOf('>', nameEnd) + 1
      buttons.push({ ...opened, inner: code.slice(opened.openEnd, start), end })
    } else {
      const tag = tagEnd(code, nameEnd)
      if (!tag) continue
      const attrs = code.slice(nameEnd, tag.end - (tag.selfClosing ? 2 : 1))
      if (tag.selfClosing) buttons.push({ start, openEnd: tag.end, attrs, inner: '', end: tag.end })
      else open.push({ name, start, openEnd: tag.end, attrs })
    }
  }
  return { buttons, icons }
}

function isNamed(button: ButtonElement): boolean {
  const attributes = attributesOf(button.attrs)
  for (const name of ['aria-label', 'aria-labelledby']) {
    const value = attributes.get(name)
    if (value !== undefined && !isEmptyValue(value)) return true
  }
  return hasText(button.inner)
}

/**
 * The buttons (code already without comments) that hold a "more" icon and have no name; how many icons there
 * are; and for how many of them the scan found a button to judge (`owned`). An icon with no owner is one the
 * scan could not judge: it sits in no button, or its button's opening tag could not be read. It is counted,
 * never skipped, so the portal test can fail on it.
 */
function scan(code: string): { icons: number; owned: number; unnamed: string[] } {
  const { buttons, icons } = buttonsAndIcons(code)
  const unnamed = new Set<ButtonElement>()
  let owned = 0
  for (const position of icons) {
    // The innermost button the icon sits in (its opening tag's attributes included).
    const owner = buttons
      .filter((b) => b.start <= position && position < b.end)
      .sort((a, b) => b.start - a.start)[0]
    if (!owner) continue
    owned++
    if (!isNamed(owner)) unnamed.add(owner)
  }
  return {
    icons: icons.length,
    owned,
    unnamed: [...unnamed].map((b) =>
      code.slice(b.start, b.openEnd).replace(/\s+/g, ' ').slice(0, 140)
    ),
  }
}

// ── The scan proves itself first ────────────────────────────────────────────────────────────────

const scanOf = (jsx: string) => scan(withoutComments(jsx))
const unnamedIn = (jsx: string) => scanOf(jsx).unnamed

describe('the scan can tell a named "more" button from an unnamed one', () => {
  it('flags a button that holds only the icon, in either spelling of button and any of the icons', () => {
    expect(
      unnamedIn('<Button variant="ghost"><MoreHorizontal className="h-4 w-4" /></Button>')
    ).toHaveLength(1)
    expect(
      unnamedIn('<button type="button"><MoreVertical className="h-4 w-4" /></button>')
    ).toHaveLength(1)
    expect(unnamedIn('<Button><Ellipsis /></Button>')).toHaveLength(1)
    expect(unnamedIn('<Button><EllipsisVertical /></Button>')).toHaveLength(1)
  })

  it('accepts an aria-label, an aria-labelledby, an sr-only span and visible text', () => {
    expect(unnamedIn('<Button aria-label="More options"><MoreHorizontal /></Button>')).toEqual([])
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a sample of JSX source, where ${name} is text to read
    const templateLabel = '<Button aria-label={`Menu for ${name}`}><MoreHorizontal /></Button>'
    expect(unnamedIn(templateLabel)).toEqual([])
    expect(unnamedIn('<Button aria-labelledby="row-title"><MoreVertical /></Button>')).toEqual([])
    expect(
      unnamedIn(
        '<Button variant="ghost">\n  <span className="sr-only">Open menu</span>\n  <MoreHorizontal />\n</Button>'
      )
    ).toEqual([])
    expect(unnamedIn('<Button><MoreHorizontal /> More</Button>')).toEqual([])
    expect(unnamedIn('<Button><MoreHorizontal />{label}</Button>')).toEqual([])
  })

  it('does not take an empty name, a title, or a label on something else for a name', () => {
    expect(unnamedIn('<Button aria-label=""><MoreHorizontal /></Button>')).toHaveLength(1)
    expect(unnamedIn("<Button aria-label={''}><MoreHorizontal /></Button>")).toHaveLength(1)
    expect(unnamedIn('<Button title="More"><MoreHorizontal /></Button>')).toHaveLength(1)
    expect(
      unnamedIn('<Button><span className="sr-only"></span><MoreHorizontal /></Button>')
    ).toHaveLength(1)
    // The label of an element inside an attribute is that element's, not the button's.
    expect(
      unnamedIn('<Button icon={<X aria-label="Close" />}><MoreVertical /></Button>')
    ).toHaveLength(1)
  })

  it('reads an opening tag past the > of an arrow function in an attribute', () => {
    const stop = 'onClick={(e) => e.stopPropagation()}'
    // The first > is inside the attribute: cut there, the button would look unnamed (or named by the icon).
    expect(
      unnamedIn(
        `<Button variant="ghost" className="h-8 w-8 p-0" ${stop}><MoreHorizontal className="h-4 w-4" /></Button>`
      )
    ).toHaveLength(1)
    expect(
      unnamedIn(`<Button ${stop} aria-label="More options"><MoreHorizontal /></Button>`)
    ).toEqual([])
    expect(
      unnamedIn(
        `<Button ${stop}><span className="sr-only">Open menu</span><MoreHorizontal /></Button>`
      )
    ).toEqual([])
  })

  it('judges each button on its own, however many follow one another or hold each other', () => {
    expect(
      unnamedIn(
        '<Button><MoreVertical /></Button><Button aria-label="Row actions"><MoreVertical /></Button>'
      )
    ).toHaveLength(1)
    expect(
      unnamedIn(
        '<Button aria-label="Row actions"><MoreVertical /></Button><Button><MoreVertical /></Button>'
      )
    ).toHaveLength(1)
    expect(unnamedIn('<Button aria-label="Outer"><span><MoreVertical /></span></Button>')).toEqual(
      []
    )
    // Two icons in one button are one button.
    expect(unnamedIn('<Button><MoreVertical /><MoreHorizontal /></Button>')).toHaveLength(1)
    // A button that closes itself and takes the icon as a prop.
    expect(unnamedIn('<Button icon={<MoreHorizontal />} />')).toHaveLength(1)
    expect(unnamedIn('<Button aria-label="More" icon={<MoreHorizontal />} />')).toEqual([])
  })

  it('looks only at an icon inside a button, and at the four "more" icons', () => {
    expect(unnamedIn('<Button>Save</Button>')).toEqual([])
    expect(unnamedIn('<div><MoreHorizontal /></div>')).toEqual([])
    expect(unnamedIn('<Button><MoreIcon /></Button>')).toEqual([])
    expect(unnamedIn('<ButtonGroup><MoreHorizontal /></ButtonGroup>')).toEqual([])
  })

  it('does not count a name, or a button, that is in a comment', () => {
    expect(
      unnamedIn('<Button>{/* aria-label="More options" */}<MoreHorizontal /></Button>')
    ).toHaveLength(1)
    expect(
      unnamedIn(
        '<Button><MoreHorizontal />{/* <span className="sr-only">Open menu</span> */}</Button>'
      )
    ).toHaveLength(1)
    expect(unnamedIn('{/* <Button><MoreHorizontal /></Button> */}')).toEqual([])
    expect(unnamedIn('// <Button><MoreHorizontal /></Button>')).toEqual([])
  })

  it('names the button it flags, so the failure says which one', () => {
    const [flagged] = unnamedIn(
      '<Button variant="ghost" className="h-8 w-8 p-0"><MoreHorizontal className="h-4 w-4" /></Button>'
    )
    expect(flagged).toBe('<Button variant="ghost" className="h-8 w-8 p-0">')
  })
})

// Task 8.20-C (the review's M2): the same icons are exported under other spellings, and an import can give
// one a local name. A row menu written that way was never inspected.
describe('the scan knows every spelling of a "more" icon', () => {
  it.each([
    'MoreHorizontalIcon',
    'MoreVerticalIcon',
    'EllipsisIcon',
    'EllipsisVerticalIcon',
    'LucideMoreHorizontal',
    'LucideMoreVertical',
    'LucideEllipsis',
    'LucideEllipsisVertical',
  ])('flags a button that holds only <%s />, and accepts it once it is named', (name) => {
    expect(unnamedIn(`<Button><${name} className="h-4 w-4" /></Button>`)).toHaveLength(1)
    expect(unnamedIn(`<button type="button"><${name} /></button>`)).toHaveLength(1)
    expect(unnamedIn(`<Button aria-label="More options"><${name} /></Button>`)).toEqual([])
  })

  it('reads an import that gives an icon a local name', () => {
    const imported = "import { Pencil, MoreHorizontal as Dots, Trash2 } from 'lucide-react'\n"
    expect(unnamedIn(`${imported}<Button><Dots className="h-4 w-4" /></Button>`)).toHaveLength(1)
    expect(unnamedIn(`${imported}<Button aria-label="More options"><Dots /></Button>`)).toEqual([])
    // Another spelling under a local name, and an import written over several lines (as Biome writes one).
    expect(
      unnamedIn(
        "import { MoreVerticalIcon as RowMenu } from 'lucide-react'\n<Button><RowMenu /></Button>"
      )
    ).toHaveLength(1)
    expect(
      unnamedIn(
        "import {\n  Pencil,\n  EllipsisVertical as Dots,\n  Trash2,\n} from 'lucide-react'\n<Button><Dots /></Button>"
      )
    ).toHaveLength(1)
    // A `type` specifier is not drawn, but one beside it is read all the same.
    expect(
      unnamedIn(
        "import { type LucideProps, LucideMoreVertical as Dots } from 'lucide-react'\n<Button><Dots /></Button>"
      )
    ).toHaveLength(1)
  })

  it('does not take another icon’s local name, a bare name, or an import in a comment for a "more" icon', () => {
    expect(
      unnamedIn("import { Pencil as Dots } from 'lucide-react'\n<Button><Dots /></Button>")
    ).toEqual([])
    expect(unnamedIn('<Button><Dots /></Button>')).toEqual([])
    expect(
      unnamedIn(
        "// import { MoreHorizontal as Dots } from 'lucide-react'\n<Button><Dots /></Button>"
      )
    ).toEqual([])
    expect(
      unnamedIn(
        "/* import { MoreHorizontal as Dots } from 'lucide-react' */\n<Button><Dots /></Button>"
      )
    ).toEqual([])
  })

  it('an alias belongs to the file that imports it', () => {
    // `Dots` is an icon in the first file only: the second has no such import.
    const first = "import { MoreHorizontal as Dots } from 'lucide-react'\n<Button><Dots /></Button>"
    expect(unnamedIn(first)).toHaveLength(1)
    expect(unnamedIn('<Button><Dots /></Button>')).toEqual([])
  })
})

// Task 8.20-C (the review's M1): an icon whose button the scan could not read was skipped without a word, so
// an unnamed button could pass. The scan now counts the icons it had a button for.
describe('the scan counts the icons it could not judge', () => {
  it('an icon in a button is owned; an icon in no button is counted and is not', () => {
    expect(scanOf('<Button><MoreHorizontal /></Button>')).toMatchObject({ icons: 1, owned: 1 })
    expect(scanOf('<Button aria-label="More"><Ellipsis /></Button>')).toMatchObject({
      icons: 1,
      owned: 1,
      unnamed: [],
    })
    expect(scanOf('<div><MoreHorizontal /></div>')).toMatchObject({
      icons: 1,
      owned: 0,
      unnamed: [],
    })
    expect(scanOf('<Button><MoreVertical /></Button><div><MoreHorizontal /></div>')).toMatchObject({
      icons: 2,
      owned: 1,
    })
  })

  it('an icon whose button has an opening tag the scan cannot read is not owned: it is not skipped silently', () => {
    // The brace never closes, so the button's opening tag has no end: the button cannot be judged, and
    // the unnamed icon inside it must not pass for that reason.
    expect(scanOf('<Button aria-label={oops><MoreHorizontal /></Button>')).toMatchObject({
      icons: 1,
      owned: 0,
    })
    expect(scanOf('<Button title={a ? "b" : c><MoreVertical /></Button>')).toMatchObject({
      icons: 1,
      owned: 0,
    })
  })

  it('every icon of several buttons is owned, named or not', () => {
    expect(
      scanOf(
        '<Button><MoreVertical /></Button><Button aria-label="Row actions"><MoreVertical /></Button>'
      )
    ).toMatchObject({ icons: 2, owned: 2 })
  })
})

// Task 8.20-C, fix round 1 (review m5): the local names an import gives went into a RegExp as they were
// written. `$` is legal in an identifier and means "end" in a pattern, so `import { MoreHorizontal as Dots$ }`
// made `<Dots$ />` match nothing and the icon was not even counted; the import reader wanted `{` straight
// after `import`, so a default import beside the braces hid the alias, and a namespace import
// (`<Icons.MoreHorizontal />`) was not read at all. No file of the portal uses these forms today: this is
// the next hole closed before it is found in a review.
describe('the scan reads every form an import can take', () => {
  it('an alias with a $ in it is an icon, and is counted', () => {
    const imported = "import { MoreHorizontal as Dots$ } from 'lucide-react'\n"

    expect(scanOf(`${imported}<Button><Dots$ /></Button>`)).toMatchObject({ icons: 1, owned: 1 })
    expect(unnamedIn(`${imported}<Button><Dots$ className="h-4 w-4" /></Button>`)).toHaveLength(1)
    expect(unnamedIn(`${imported}<Button aria-label="More options"><Dots$ /></Button>`)).toEqual([])
    // The other characters an identifier can hold.
    expect(
      unnamedIn("import { Ellipsis as $Menu_2 } from 'lucide-react'\n<Button><$Menu_2 /></Button>")
    ).toHaveLength(1)
  })

  it('an alias is matched as a name, never as a pattern', () => {
    const imported = "import { MoreHorizontal as Dots$ } from 'lucide-react'\n"

    // Another name is not taken for it, and its own stem alone is not an icon.
    expect(scanOf(`${imported}<Button><DotsX /></Button>`).icons).toBe(0)
    expect(scanOf(`${imported}<Button><Dots /></Button>`).icons).toBe(0)
  })

  it('reads an import with a default import before the braces', () => {
    const imported = "import Icon, { MoreHorizontal as Dots } from 'lucide-react'\n"

    expect(unnamedIn(`${imported}<Button><Dots /></Button>`)).toHaveLength(1)
    expect(unnamedIn(`${imported}<Button aria-label="More options"><Dots /></Button>`)).toEqual([])
    // Over several lines, as Biome writes a long one.
    expect(
      unnamedIn(
        "import Icon, {\n  Pencil,\n  EllipsisVertical as Dots,\n} from 'lucide-react'\n<Button><Dots /></Button>"
      )
    ).toHaveLength(1)
  })

  it('reads a namespace import: <Icons.MoreHorizontal /> is a "more" icon', () => {
    const imported = "import * as Icons from 'lucide-react'\n"

    expect(scanOf(`${imported}<Button><Icons.MoreHorizontal /></Button>`)).toMatchObject({
      icons: 1,
      owned: 1,
    })
    expect(
      unnamedIn(`${imported}<Button><Icons.MoreHorizontal className="h-4 w-4" /></Button>`)
    ).toHaveLength(1)
    // Every spelling of the icons, under any local name of the namespace.
    expect(unnamedIn(`${imported}<Button><Icons.LucideEllipsisVertical /></Button>`)).toHaveLength(
      1
    )
    expect(
      unnamedIn("import * as Lucide from 'lucide-react'\n<Button><Lucide.Ellipsis /></Button>")
    ).toHaveLength(1)
    expect(
      unnamedIn(`${imported}<Button aria-label="More options"><Icons.MoreVerticalIcon /></Button>`)
    ).toEqual([])
    // Another icon of the namespace is not a "more" icon.
    expect(unnamedIn(`${imported}<Button><Icons.Pencil /></Button>`)).toEqual([])
    // The dot is a dot, not "any character": a name that merely looks like the member is no icon.
    expect(scanOf(`${imported}<Button><IconsXMoreHorizontal /></Button>`).icons).toBe(0)
  })

  it('a namespace belongs to the file that imports it', () => {
    expect(scanOf('<Button><Icons.MoreHorizontal /></Button>').icons).toBe(0)
  })
})

// ── The portal ──────────────────────────────────────────────────────────────────────────────────

/**
 * "More" icons that sit in no button the scan can read, by file, with how many. EMPTY today: every one of the
 * portal's twenty-one sits in a `<Button>` or a `<button>`. An entry is only for an icon that genuinely has
 * no button around it (a menu trigger that wraps a plain element, say), with the reason written beside it. It
 * is never a way to silence an unnamed button: a button the scan cannot read is a scan to teach, not a file
 * to list.
 */
const ICONS_IN_NO_READABLE_BUTTON: Record<string, number> = {}

describe('the portal’s "more" menu buttons', () => {
  it('every one has an accessible name', () => {
    const offenders: string[] = []
    const strays: string[] = []
    let icons = 0
    let owned = 0
    for (const file of portalSourceFiles()) {
      if (!file.endsWith('.tsx')) continue
      const source = readPortalSource(file)
      // Every spelling of the icons holds one of these three words (`MoreHorizontalIcon`, `LucideEllipsis`).
      if (!/MoreHorizontal|MoreVertical|Ellipsis/.test(source)) continue
      const found = scan(withoutComments(source))
      icons += found.icons
      owned += found.owned
      const stray = found.icons - found.owned
      const allowed = ICONS_IN_NO_READABLE_BUTTON[file] ?? 0
      if (stray !== allowed) {
        strays.push(
          `${file}: ${stray} "more" icon(s) in no button the scan could read (the list allows ${allowed})`
        )
      }
      for (const button of found.unnamed) offenders.push(`${file}: ${button}`)
    }

    // A scan that found next to nothing would pass for the wrong reason (twenty-one icons today).
    expect(icons).toBeGreaterThan(15)
    // Every icon has a button the scan judged: none was skipped because its button could not be read.
    const allowedTotal = Object.values(ICONS_IN_NO_READABLE_BUTTON).reduce((sum, n) => sum + n, 0)
    expect(
      strays,
      `the scan could not find a button for these icons, so it could not tell whether they are named:\n${strays.join('\n')}`
    ).toEqual([])
    expect(owned).toBe(icons - allowedTotal)
    expect(
      offenders,
      `these buttons hold only a "more" icon and have no accessible name (add <span className="sr-only">Open menu</span>, or an aria-label):\n${offenders.join('\n')}`
    ).toEqual([])
  })
})
