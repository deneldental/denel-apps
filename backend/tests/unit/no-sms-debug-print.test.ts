/**
 * Final-fix V-4 (final review R2 #7) — the real send path writes no recipient's number to stdout.
 *
 * `sendSMS` still carried a leftover debug print, `console.log('[SMS DEBUG] Sending to <endpoint> |
 * From: <sender> | To: <number>')`, so every text a patient got wrote that patient's number into the
 * server's log. The `logger.debug` line right after it says what is needed (endpoint, sender, how many)
 * without a number. The print is gone; this test keeps it from coming back, in two ways: no backend
 * source writes an `[SMS DEBUG]` line, and no `console` call in `lib/sms.ts` reads the Hubtel request's
 * body (where the number is). The dev-simulation block (`[SMS DEV MODE]`, which runs only when real
 * sending is off) prints the numbers it would have sent to on purpose and is not what this is about.
 */
import { readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { BACKEND_SRC, codeLines, sourceFiles } from './_source-scan'

const DEBUG_PRINT = /\[SMS DEBUG\]/

/** The text of every `console.<method>(…)` call in `text`, comments left out by the parser. */
function consoleCalls(text: string): string[] {
  const source = ts.createSourceFile(
    'scan.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  )
  const calls: string[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(source) === 'console'
    )
      calls.push(node.getText(source))
    ts.forEachChild(node, visit)
  }
  visit(source)
  return calls
}

/** What the removed print looked like: it read the Hubtel request body's `To`. */
const READS_THE_REQUEST_BODY = /\bbody\b|\.To\b/

describe('no leftover debug print writes a recipient number to stdout', () => {
  it('the scans can see the print they look for', () => {
    const old =
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a sample of the source line the scan must find, not a template
      "console.log(`[SMS DEBUG] Sending to ${endpoint} | From: ${from} | To: ${isSingle ? (body as any).To : 'MULTIPLE'}`)"
    expect(codeLines(old).filter((l) => DEBUG_PRINT.test(l.text))).toHaveLength(1)
    // A comment may name it while explaining why it is gone.
    expect(
      codeLines('// the [SMS DEBUG] print was removed').filter((l) => DEBUG_PRINT.test(l.text))
    ).toHaveLength(0)

    const calls = consoleCalls(`${old}\nlogger.debug({ endpoint }, 'x')\nconsole.log('ready')`)
    expect(calls).toHaveLength(2)
    expect(calls.filter((c) => READS_THE_REQUEST_BODY.test(c))).toHaveLength(1)
  })

  it('no backend source writes an [SMS DEBUG] line', () => {
    const found = sourceFiles().flatMap((file) => {
      const text = readFileSync(file, 'utf8')
      // A file that never spells it has nothing to parse; the parser only reads the few that do.
      if (!DEBUG_PRINT.test(text)) return []
      return codeLines(text)
        .filter((l) => DEBUG_PRINT.test(l.text))
        .map(
          (l) => `${relative(BACKEND_SRC, file).split(sep).join('/')}:${l.line}  ${l.text.trim()}`
        )
    })
    expect(found, `use logger.debug without the number:\n${found.join('\n')}`).toEqual([])
  })

  it("no console call in lib/sms.ts reads the Hubtel request's body", () => {
    const calls = consoleCalls(readFileSync(join(BACKEND_SRC, 'lib', 'sms.ts'), 'utf8'))

    // The file still prints (the dev simulation and a success line), so the scan is not looking at nothing.
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.filter((c) => READS_THE_REQUEST_BODY.test(c))).toEqual([])
  })
})
