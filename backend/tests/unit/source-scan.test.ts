/**
 * The comment-stripping helper behind the backend's source-scan guards (`_source-scan.ts`,
 * T1 / 6-7).
 *
 * It used to be line-based. These are the cases that fooled it (demonstrated in audit 6, §4.1) and
 * the cases a pattern-based scanner gets wrong; they hold for the parser-based one that replaced
 * it. A line of the samples below is a line of source under test, so some hold `${`, `/*` and
 * `//` on purpose.
 */
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { codeLines, commentRanges, sourceFiles, withoutComments } from './_source-scan'

const texts = (source: string) => codeLines(source).map((l) => l.text)

describe('the three cases that fooled the line-based scan', () => {
  it('1. code after a block comment on the same line is still code (it was dropped whole)', () => {
    const lines = codeLines("/* tolerate */ if (err.code === '23505') return conflict()")

    expect(lines).toHaveLength(1)
    expect(lines[0].line).toBe(1)
    expect(lines[0].text).toContain("err.code === '23505'")
    expect(lines[0].text).not.toContain('tolerate')
  })

  it('2. a comment after code on the same line is not code (it satisfied a "must call" check)', () => {
    const lines = codeLines('const hash = await hashPassword(pw) // checkPasswordPolicy(pw)')

    expect(lines).toHaveLength(1)
    expect(lines[0].text).toContain('hashPassword(pw)')
    expect(lines[0].text).not.toContain('checkPasswordPolicy')

    const block = codeLines('await hashPassword(pw) /* checkPasswordPolicy(pw) */')
    expect(block[0].text).not.toContain('checkPasswordPolicy')
  })

  it('3. "/*", "*/" and "//" inside a string, a template or a regular expression start and end nothing', () => {
    const source = [
      "const glob = 'src/**/*.ts'; if (a.code === '23505') {}",
      "const closing = '*/'; if (b.code === '23505') {}",
      "const url = 'https://example.test/x'; if (c.code === '23505') {}",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the text of a template literal, on purpose
      'const t = `${base}//x/* not a comment */`; if (d.code === "23505") {}',
      'const re = /[/*]+/g; if (e.code === "23505") {}',
      "/* a real comment */ if (f.code === '23505') {}",
      '// a real line comment g.code === "23505"',
      'const last = 1',
    ].join('\n')

    const found = texts(source)

    // Every code line survives with its violation; the two real comments do not.
    expect(found.filter((t) => /\b[a-f]\.code === ['"]23505['"]/.test(t))).toHaveLength(6)
    expect(found.join('\n')).not.toContain('g.code')
    expect(found.join('\n')).not.toContain('a real')
    expect(found[found.length - 1]).toBe('const last = 1')
  })
})

describe('what a comment is', () => {
  it('a whole-line comment and every line of a block comment are left out, and line numbers hold', () => {
    const source = [
      'const a = 1', // 1
      '// one', // 2
      '/*', // 3
      " * err.code === '23505' never matches", // 4
      ' */', // 5
      '/** doc', // 6
      ' * comment */', // 7
      'const b = 2', // 8
    ].join('\n')

    expect(codeLines(source)).toEqual([
      { line: 1, text: 'const a = 1' },
      { line: 8, text: 'const b = 2' },
    ])
  })

  it('blank lines stay, and a file with no comment is returned as it is', () => {
    const source = 'const a = 1\n\nconst b = 2\n'

    expect(withoutComments(source)).toBe(source)
    expect(codeLines(source).map((l) => l.line)).toEqual([1, 2, 3, 4])
  })

  it('a comment inside a template placeholder is a comment; the text of the template is not', () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the text of a template literal, on purpose
    const source = 'const t = `a ${b /* real */ + 1} // text, ${`in ${c}`}`'

    // The comment (10 characters) and the two spaces around it become 12 spaces.
    expect(withoutComments(source)).toBe(
      `const t = \`a \${b${' '.repeat(12)}+ 1} // text, \${\`in \${c}\`}\``
    )
  })

  it('a comment at the very end, with no line break after it, is found', () => {
    expect(texts('const a = 1 // end')).toEqual(['const a = 1'])
    expect(texts('const a = 1\n// end')).toEqual(['const a = 1'])
    expect(texts('const a = 1\n/* end */')).toEqual(['const a = 1'])
  })

  it('a division is a division, a regular expression is a regular expression', () => {
    expect(texts('x = a / b /* comment */ / c')).toEqual([`x = a / b${' '.repeat(15)}/ c`])
    expect(texts('const half = (total) / 2 // c')).toEqual(['const half = (total) / 2'])
    expect(texts('if (/[//]/.test(path)) go() // c')).toEqual(['if (/[//]/.test(path)) go()'])
  })

  it('comment ranges are exact: the text of each is the comment', () => {
    const source = "const s = '//x' /* one */ + 2 // two"
    const found = commentRanges(source).map(([start, end]) => source.slice(start, end))

    expect(found).toEqual(['/* one */', '// two'])
  })

  it('a comment keeps every code character in its column', () => {
    const source = 'a(/* x */ b)'

    expect(withoutComments(source)).toBe('a(        b)')
    expect(withoutComments(source).length).toBe(source.length)
  })
})

describe('over the real backend source', () => {
  // The parser says what is code; if the helper ever touched a code character, the tokens of the
  // stripped text would differ from the tokens of the original. Also: no comment is left behind.
  const tokensOf = (text: string) => {
    const source = ts.createSourceFile('t.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const out: string[] = []
    const visit = (node: ts.Node) => {
      if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)
        return
      const children = node.getChildren(source)
      if (children.length === 0) out.push(`${node.kind}:${node.getText(source)}`)
      else for (const child of children) visit(child)
    }
    visit(source)
    return out
  }

  it('there are files to check (this cannot go blind)', () => {
    expect(sourceFiles().length).toBeGreaterThan(200)
  })

  it('stripping changes no code token in any file, and leaves no comment', () => {
    const changed: string[] = []
    let withComments = 0
    for (const file of sourceFiles()) {
      const text = readFileSync(file, 'utf8')
      const stripped = withoutComments(text)
      if (stripped !== text) withComments++
      if (stripped.length !== text.length) changed.push(`${file}: length`)
      else if (JSON.stringify(tokensOf(stripped)) !== JSON.stringify(tokensOf(text)))
        changed.push(`${file}: tokens`)
      else if (commentRanges(stripped).length > 0) changed.push(`${file}: a comment is left`)
    }

    expect(changed).toEqual([])
    expect(withComments).toBeGreaterThan(200)
  })
})
