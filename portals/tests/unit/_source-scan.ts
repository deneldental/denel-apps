/**
 * Helpers for the tests that read the portal's source to keep a rule from being forgotten (one place
 * for the SMS sender name, no light-background logo on a dark surface). Not a test itself.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

/** `portals/src`, wherever the tests are run from. */
export const PORTAL_SRC = resolve(__dirname, '../../src')

/** Every `.ts` / `.tsx` file under `dir`, as a path relative to `portals/src` with forward slashes. */
export function portalSourceFiles(dir: string = PORTAL_SRC, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) portalSourceFiles(full, out)
    else if (/\.tsx?$/.test(name)) out.push(relative(PORTAL_SRC, full).split(sep).join('/'))
  }
  return out
}

/**
 * The code of `text` with every comment taken out: block comments (including JSX `{/* … *\/}`), and
 * `//` comments — a line that holds nothing else goes, one after code leaves the code. A comment may
 * name the thing a rule forbids when it explains why.
 *
 * A small scanner, not a pattern (Task 4.8): strings, template literals, JSX text and attributes,
 * and regular expressions are code, so a `/*` or `//` inside them — `accept="image/*"`,
 * `https://…`, `/[/*]+/` — starts nothing. The pattern this replaced took them for comments, and a
 * string like `accept="image/*"` hid everything up to the next real comment's end from every guard
 * reading the file. The scanner's guesses (is this `/` a regular expression, is this `<` JSX?) fail
 * towards keeping text, never towards hiding it.
 */
export function withoutComments(text: string): string {
  return new CommentStripper(text).strip()
}

/** A source file of the portal, read, relative to `portals/src`. */
export function readPortalSource(relativePath: string): string {
  return readFileSync(join(PORTAL_SRC, relativePath), 'utf8')
}

// ── The scanner ───────────────────────────────────────────────────────────────

/** Words after which a `/` starts a regular expression and a `<` starts JSX. */
const EXPRESSION_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
])

/** What came last before the scanner's position, as far as `/` and `<` care. */
type Previous =
  | { kind: 'start' }
  | { kind: 'punctuation'; char: string }
  | { kind: 'word'; word: string }
  | { kind: 'value' }

const isIdentifierStart = (ch: string) => /[A-Za-z_$À-￿]/.test(ch)
const isIdentifierPart = (ch: string) => /[\w$À-￿]/.test(ch)

class CommentStripper {
  private out = ''
  private i = 0

  constructor(private readonly text: string) {}

  strip(): string {
    this.code(false)
    return this.out
  }

  /** Code, until the end — or, inside `${…}` or a JSX `{…}`, until its closing brace (not taken). */
  private code(untilClosingBrace: boolean): void {
    const t = this.text
    let previous: Previous = { kind: 'start' }
    let depth = 0
    while (this.i < t.length) {
      const ch = t[this.i]
      const next = t[this.i + 1]
      if (ch === '/' && next === '/') {
        this.lineComment()
      } else if (ch === '/' && next === '*') {
        this.blockComment()
      } else if (ch === "'" || ch === '"') {
        this.string(ch)
        previous = { kind: 'value' }
      } else if (ch === '`') {
        this.template()
        previous = { kind: 'value' }
      } else if (ch === '/') {
        if (expressionMayStart(previous) && this.regularExpression()) previous = { kind: 'value' }
        else {
          this.take(1)
          previous = { kind: 'punctuation', char: '/' }
        }
      } else if (ch === '<') {
        if (expressionMayStart(previous) && this.jsxElementAt()) previous = { kind: 'value' }
        else {
          this.take(1)
          previous = { kind: 'punctuation', char: '<' }
        }
      } else if (ch === '{') {
        depth++
        this.take(1)
        previous = { kind: 'punctuation', char: '{' }
      } else if (ch === '}') {
        if (untilClosingBrace && depth === 0) return
        depth--
        this.take(1)
        previous = { kind: 'punctuation', char: '}' }
      } else if (ch === ')' || ch === ']') {
        this.take(1)
        previous = { kind: 'value' }
      } else if (/\s/.test(ch)) {
        this.take(1)
      } else if (isIdentifierStart(ch)) {
        const start = this.i
        while (this.i < t.length && isIdentifierPart(t[this.i])) this.i++
        const word = t.slice(start, this.i)
        this.out += word
        // After a `.` it is a property — `api.delete<T>(…)` — never a keyword.
        const property: boolean = previous.kind === 'punctuation' && previous.char === '.'
        previous = { kind: 'word', word: property ? '' : word }
      } else if (/[0-9]/.test(ch)) {
        while (this.i < t.length && /[\w.]/.test(t[this.i])) this.take(1)
        previous = { kind: 'value' }
      } else {
        this.take(1)
        previous = { kind: 'punctuation', char: ch }
      }
    }
  }

  /** Copy `count` characters as they are. */
  private take(count: number): void {
    this.out += this.text.slice(this.i, this.i + count)
    this.i += count
  }

  /** `// …`: dropped. A line that held nothing else goes too, its line break with it. */
  private lineComment(): void {
    const t = this.text
    while (this.i < t.length && t[this.i] !== '\n' && t[this.i] !== '\r') this.i++
    const lineStart = this.out.lastIndexOf('\n') + 1
    if (this.out.slice(lineStart).trim() === '') {
      this.out = this.out.slice(0, lineStart)
      if (t[this.i] === '\r') this.i++
      if (t[this.i] === '\n') this.i++
    }
  }

  /** `/* … *\/`: dropped (one never closed runs to the end, as it does for the compiler). */
  private blockComment(): void {
    const end = this.text.indexOf('*/', this.i + 2)
    this.i = end === -1 ? this.text.length : end + 2
  }

  /** `'…'` or `"…"`, kept. One left open ends at its line's end, so it can swallow no more. */
  private string(quote: string): void {
    const t = this.text
    this.take(1)
    while (this.i < t.length) {
      const ch = t[this.i]
      if (ch === '\\') this.take(2)
      else if (ch === quote) {
        this.take(1)
        return
      } else if (ch === '\n' || ch === '\r') return
      else this.take(1)
    }
  }

  /** `` `…${code}…` ``, kept; the code inside each `${…}` is code (its comments go). */
  private template(): void {
    const t = this.text
    this.take(1)
    while (this.i < t.length) {
      const ch = t[this.i]
      if (ch === '\\') this.take(2)
      else if (ch === '`') {
        this.take(1)
        return
      } else if (ch === '$' && t[this.i + 1] === '{') {
        this.take(2)
        this.code(true)
        if (t[this.i] === '}') this.take(1)
      } else this.take(1)
    }
  }

  /**
   * A regular expression at `/`, kept — when one closes on the same line; otherwise the `/` was a
   * division after all and nothing is taken.
   */
  private regularExpression(): boolean {
    const t = this.text
    let j = this.i + 1
    let inClass = false
    while (j < t.length) {
      const ch = t[j]
      if (ch === '\n' || ch === '\r') return false
      if (ch === '\\') j += 2
      else if (inClass) {
        if (ch === ']') inClass = false
        j++
      } else if (ch === '[') {
        inClass = true
        j++
      } else if (ch === '/') {
        j++
        while (j < t.length && /[a-z]/i.test(t[j])) j++
        this.take(j - this.i)
        return true
      } else j++
    }
    return false
  }

  /**
   * A JSX element at `<`, kept — when its opening tag reads as one (`<T,>(x) => …` or a type such
   * as `<string>` does not). Then its attributes, its text and its closing tag are copied as they
   * are, and only the code inside its `{…}` has comments to take out.
   */
  private jsxElementAt(): boolean {
    if (this.openingTagEnd(this.i) === -1) return false
    this.jsxElement()
    return true
  }

  /** Where the opening tag starting at `<` ends (just after its `>`), or -1 if it is not one. */
  private openingTagEnd(at: number): number {
    const t = this.text
    let j = at + 1
    if (t[j] === '>') return j + 1 // a fragment, `<>`
    const nameStart = j
    while (j < t.length && /[\w$.:-]/.test(t[j])) j++
    if (j === nameStart || !isIdentifierStart(t[nameStart])) return -1
    // A generic arrow function's type parameters, `<K extends keyof T>(…) =>`: TypeScript reads
    // `<X extends` as those in a .tsx file too.
    if (/^\s+extends\b/.test(t.slice(j, j + 12))) return -1
    if (t[j] === '<') j = skipBalanced(t, j, '<', '>') // type arguments, `<Select<string> …>`
    if (j === -1) return -1
    while (j < t.length) {
      while (j < t.length && /\s/.test(t[j])) j++
      if (t[j] === '>') return j + 1
      if (t[j] === '/' && t[j + 1] === '>') return j + 2
      if (t[j] === '{') {
        j = skipBalanced(t, j, '{', '}')
        if (j === -1) return -1
        continue
      }
      const attributeStart = j
      while (j < t.length && /[\w$:.-]/.test(t[j])) j++
      if (j === attributeStart) return -1
      while (j < t.length && /\s/.test(t[j])) j++
      if (t[j] !== '=') continue
      j++
      while (j < t.length && /\s/.test(t[j])) j++
      if (t[j] === '"' || t[j] === "'") {
        const close = t.indexOf(t[j], j + 1)
        if (close === -1) return -1
        j = close + 1
      } else if (t[j] === '{') {
        j = skipBalanced(t, j, '{', '}')
        if (j === -1) return -1
      } else return -1
    }
    return -1
  }

  /** An element from its `<`: the opening tag, then — unless it closes itself — its children. */
  private jsxElement(): void {
    const t = this.text
    this.take(1) // <
    if (t[this.i] === '>') {
      this.take(1)
      this.jsxChildren()
      return
    }
    while (this.i < t.length && /[\w$.:-]/.test(t[this.i])) this.take(1)
    if (t[this.i] === '<') {
      const end = skipBalanced(t, this.i, '<', '>')
      this.take((end === -1 ? t.length : end) - this.i)
    }
    while (this.i < t.length) {
      const ch = t[this.i]
      if (ch === '/' && t[this.i + 1] === '>') {
        this.take(2)
        return
      }
      if (ch === '>') {
        this.take(1)
        this.jsxChildren()
        return
      }
      if (ch === '/' && t[this.i + 1] === '*') this.blockComment()
      else if (ch === '/' && t[this.i + 1] === '/') this.lineComment()
      else if (ch === '{') this.jsxExpression()
      else if (ch === '"' || ch === "'") {
        // An attribute's value: no escapes, and it may run over lines.
        const close = t.indexOf(ch, this.i + 1)
        this.take((close === -1 ? t.length : close + 1) - this.i)
      } else this.take(1)
    }
  }

  /** Text, `{…}` expressions and nested elements, up to and including the closing tag. */
  private jsxChildren(): void {
    const t = this.text
    while (this.i < t.length) {
      const ch = t[this.i]
      if (ch === '<' && t[this.i + 1] === '/') {
        const close = t.indexOf('>', this.i)
        this.take((close === -1 ? t.length : close + 1) - this.i)
        return
      }
      if (ch === '<') this.jsxElement()
      else if (ch === '{') this.jsxExpression()
      else this.take(1) // JSX text: quotes, apostrophes and slashes are just text
    }
  }

  /** `{…}` in JSX: code, so `{/* … *\/}` loses its comment. */
  private jsxExpression(): void {
    this.take(1)
    this.code(true)
    if (this.text[this.i] === '}') this.take(1)
  }
}

/** After `previous`, does an expression start — so `/` opens a regular expression, `<` JSX? */
function expressionMayStart(previous: Previous): boolean {
  if (previous.kind === 'start') return true
  if (previous.kind === 'punctuation') return true
  if (previous.kind === 'word') return EXPRESSION_KEYWORDS.has(previous.word)
  return false
}

/** Just after the bracket that closes the one at `at` (counted plainly), or -1. */
function skipBalanced(text: string, at: number, open: string, close: string): number {
  let depth = 0
  for (let j = at; j < text.length; j++) {
    if (text[j] === open) depth++
    else if (text[j] === close) {
      depth--
      if (depth === 0) return j + 1
    }
  }
  return -1
}
