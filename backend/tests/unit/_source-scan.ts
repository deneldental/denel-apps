/**
 * Helpers for the tests that read the backend source to keep a rule from being forgotten
 * (no raw SQLSTATE checks, no hard-coded public addresses, one password rule). Not a test itself.
 *
 * Comments are found with the TypeScript parser (T1 / 6-7), not with a pattern. The line-based
 * version this replaces took a line that STARTED with `//` or `/*` for a comment and every other
 * line for code, so `/* tolerate *\/ if (err.code === '23505') return conflict()` was dropped whole
 * (a violation nobody saw) and `hashPassword(pw) // checkPasswordPolicy(pw)` was kept whole (a
 * comment that satisfied a "must call" check). Every character of a token belongs to the parser's
 * token and everything between two tokens is trivia, so a `//` or `/*` inside a string, a template
 * or a regular expression can never be read as a comment, and a real comment is found wherever it
 * stands. The scanner only ever looks at trivia, never at code, so it needs no guess about what a
 * `/` or a backtick means.
 */
import { readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/** `backend/src`, wherever the tests are run from. */
export const BACKEND_SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../../src')

/** Every `.ts` file under `dir`. */
export function sourceFiles(dir: string = BACKEND_SRC, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (name.endsWith('.ts')) out.push(full)
  }
  return out
}

const rangesOfText = new Map<string, Array<[number, number]>>()

/** [start, end) of every comment in `text`, in order. */
export function commentRanges(text: string): Array<[number, number]> {
  const known = rangesOfText.get(text)
  if (known) return known
  const source = ts.createSourceFile(
    'scan.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  )
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard)
  const ranges: Array<[number, number]> = []

  /** The comments between a token's full start and its first character: only trivia lies there. */
  const trivia = (from: number, to: number) => {
    if (to <= from) return
    scanner.setText(text, from, to - from)
    for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
      if (
        kind === ts.SyntaxKind.SingleLineCommentTrivia ||
        kind === ts.SyntaxKind.MultiLineCommentTrivia
      )
        ranges.push([scanner.getTokenStart(), scanner.getTokenEnd()])
    }
  }

  const visit = (node: ts.Node) => {
    // A JSDoc block is a node of its own, but its text lies in the next token's trivia, which is
    // scanned anyway.
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)
      return
    const children = node.getChildren(source)
    if (children.length === 0) trivia(node.getFullStart(), node.getStart(source))
    else for (const child of children) visit(child)
  }
  visit(source)
  ranges.sort((a, b) => a[0] - b[0])
  // A guard reads each file several times; parsing it once is enough.
  rangesOfText.set(text, ranges)
  return ranges
}

/**
 * `text` with every comment replaced by spaces. Line breaks inside a block comment stay, so every
 * code character keeps its line number and its column.
 */
export function withoutComments(text: string): string {
  const ranges = commentRanges(text)
  if (ranges.length === 0) return text
  let out = ''
  let at = 0
  for (const [start, end] of ranges) {
    out += text.slice(at, start)
    out += text.slice(start, end).replace(/[^\r\n]/g, ' ')
    at = end
  }
  return out + text.slice(at)
}

/**
 * The lines of `text` that hold code, with their 1-based numbers and the comments taken out of
 * them. A line that held nothing but a comment is left out (a comment may name the thing a rule
 * forbids when it is explaining why); a line of code with a comment after it or before it keeps
 * its code. Blank lines stay, as they were.
 */
export function codeLines(text: string): Array<{ line: number; text: string }> {
  const original = text.split('\n')
  const stripped = withoutComments(text).split('\n')
  const out: Array<{ line: number; text: string }> = []
  stripped.forEach((raw, i) => {
    if (raw !== original[i]) {
      if (raw.trim() === '') return // the whole line was comment
      out.push({ line: i + 1, text: raw.trimEnd() })
    } else out.push({ line: i + 1, text: raw })
  })
  return out
}
