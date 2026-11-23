/**
 * The strings a source file's CODE holds, read with the TypeScript parser (batch B2). A comment is
 * not a node, so it is never read, and the pieces of a template literal are found whatever the
 * lines around them look like. The line-based helpers in `_source-scan.ts` can be fooled by a
 * string that spans lines or by `//` inside a string, so the tests that check the WORDS the backend
 * serves read them here. Not a test itself.
 */
import { readFileSync } from 'node:fs'
import ts from 'typescript'

export interface QuotedString {
  /** 1-based line of the string's first character. */
  line: number
  /** The string without its quotes (a template's literal pieces one by one). */
  text: string
}

/**
 * Every string a file's code holds: quoted, a plain template, or a piece of a template; in a
 * .tsx file, the text between tags too.
 */
export function quotedStrings(file: string): QuotedString[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  const found: QuotedString[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      found.push({
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        text: node.text,
      })
    }
    // The words a screen prints between tags (a .tsx file).
    if (ts.isJsxText(node) && node.text.trim() !== '') {
      found.push({
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        text: node.text.trim(),
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}
