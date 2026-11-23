/**
 * The comment-stripping helper behind the source-scan guards (`_source-scan.ts`, Task 4.8,
 * carry-over b).
 *
 * It used to take everything from a `/*` to the next `*\/` for a comment, wherever it stood. So a
 * string such as `accept="image/*"` opened a "comment" that swallowed the code after it, up to the
 * end of the next real comment — and every guard reading that file went blind there. It is a small
 * scanner now: strings, template literals, JSX text and regular expressions are code, and only a
 * real comment is taken out.
 */
import { describe, expect, it } from 'vitest'
import { withoutComments } from './_source-scan'

describe('withoutComments', () => {
  it('a "/*" inside a string does not start a comment', () => {
    const code = [
      '<input type="file" accept="image/*" />',
      'const from = branding.smsSenderId',
      '{/* a real comment */}',
    ].join('\n')
    expect(withoutComments(code)).toBe(
      ['<input type="file" accept="image/*" />', 'const from = branding.smsSenderId', '{}'].join(
        '\n'
      )
    )
    expect(withoutComments("const glob = 'src/**/*.ts'; const b = 2 /* c */")).toBe(
      "const glob = 'src/**/*.ts'; const b = 2 "
    )
    // Nor does a "*/" inside a string end a real one early.
    expect(withoutComments("/* a */ const s = '*/'; /* b */ const t = 1")).toBe(
      " const s = '*/';  const t = 1"
    )
  })

  it('a URL with "//" is not a comment, in a string or in JSX text', () => {
    expect(withoutComments("const url = 'https://example.test/a' // a note\nfetch(url)")).toBe(
      "const url = 'https://example.test/a' \nfetch(url)"
    )
    expect(withoutComments('<a href="https://example.test">https://example.test/b</a>')).toBe(
      '<a href="https://example.test">https://example.test/b</a>'
    )
  })

  it('a real block comment is taken out — a doc comment over several lines, and a JSX one', () => {
    expect(withoutComments('call(/* one */ 1, /** two\n * lines */ 2)')).toBe('call( 1,  2)')
    expect(withoutComments('<div>{/* smsSenderId */}</div>')).toBe('<div>{}</div>')
  })

  it('a real line comment is taken out: a whole line goes, one after code leaves the code', () => {
    expect(withoutComments('const a = 1\n  // the whole line\nconst b = 2 // after code\n')).toBe(
      'const a = 1\nconst b = 2 \n'
    )
  })

  it('an apostrophe in JSX text is text: it opens no string, and "//" or "/*" beside it are text too', () => {
    const jsx = [
      'const Note = () => (',
      "  <p>Don't stop, it's /* text, not a comment */ fine // still text</p>",
      ')',
    ].join('\n')
    expect(withoutComments(jsx)).toBe(jsx)
    // After the element closes, a comment on the same line is a comment again.
    expect(withoutComments("const x = <p>Don't</p> // smsSenderId")).toBe("const x = <p>Don't</p> ")
  })

  it('template literals: their text is kept, comments in their placeholders are not', () => {
    // The source under test holds template literals, so these strings hold `${`.
    const source =
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the text of a template literal, on purpose
      "const t = `a /* text */ ${b /* real */ + '/*'} // text, ${`in ${c}`}`"
    const stripped =
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the text of a template literal, on purpose
      "const t = `a /* text */ ${b  + '/*'} // text, ${`in ${c}`}`"
    expect(withoutComments(source)).toBe(stripped)
  })

  it('regular expressions holding "/*" or "//" are code', () => {
    expect(withoutComments('const re = /[/*]+/g; const n = 1 // c')).toBe(
      'const re = /[/*]+/g; const n = 1 '
    )
    expect(withoutComments('if (/[//]/.test(path)) go() /* c */')).toBe(
      'if (/[//]/.test(path)) go() '
    )
  })

  it('a division is a division, not the start of a regular expression', () => {
    expect(withoutComments('x = a / b /* comment */ / c')).toBe('x = a / b  / c')
    expect(withoutComments('const half = (total) / 2 // c')).toBe('const half = (total) / 2 ')
  })

  it('JSX attributes, nested elements and expressions in JSX', () => {
    const code = [
      'return (',
      '  <Field label=\'Name\' hint="a/*b" onClick={() => go(/* why */ 1)}>',
      '    <span>{items.map((i) => <b key={i}>{i}</b>)}</span>',
      '    {/* gone */}',
      '  </Field>',
      ')',
    ].join('\n')
    expect(withoutComments(code)).toBe(
      [
        'return (',
        '  <Field label=\'Name\' hint="a/*b" onClick={() => go( 1)}>',
        '    <span>{items.map((i) => <b key={i}>{i}</b>)}</span>',
        '    {}',
        '  </Field>',
        ')',
      ].join('\n')
    )
  })

  it('type arguments are not JSX', () => {
    const code =
      "const [s, setS] = useState<string>('') // c\nconst m = new Map<string, number[]>()"
    expect(withoutComments(code)).toBe(
      "const [s, setS] = useState<string>('') \nconst m = new Map<string, number[]>()"
    )
  })

  // Both found by checking the scanner against TypeScript's own parser over every portal and HR
  // source file: each made it read the code after it as JSX text, keeping the comments there.
  it('a generic arrow function’s type parameters are not JSX', () => {
    const code = [
      'const update = <K extends keyof Form>(key: K, value: Form[K]) => set(key, value)',
      '// a comment after it',
      'const after = 1',
    ].join('\n')
    expect(withoutComments(code)).toBe(
      [
        'const update = <K extends keyof Form>(key: K, value: Form[K]) => set(key, value)',
        'const after = 1',
      ].join('\n')
    )
  })

  it('a keyword used as a property name is a property: `api.delete<T>(…)` is a call', () => {
    expect(withoutComments('const res = await api.delete<any>(url)\n// gone\nreturn res')).toBe(
      'const res = await api.delete<any>(url)\nreturn res'
    )
  })
})
