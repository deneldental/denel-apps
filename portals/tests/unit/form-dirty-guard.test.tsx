/**
 * The unsaved-changes guard asks the browser to warn before the page is left only while there is
 * unsaved work on screen (fix batch F2a, UX-28; the portal copy of the HR hook, walk problem P1-28).
 *
 * `useFormDirtyGuard` armed a `beforeunload` listener for the whole life of the page, so a sheet
 * that is mounted but closed — and compared with a saved record, so it looks "different" — made the
 * browser ask "Leave site?" on a page where nothing was being edited (CRM -> SMS Templates did
 * exactly that). The guard is told whether its sheet or dialog is `open`, and warns only about work
 * that is on screen: open AND changed.
 *
 * Task 8.13 (P2-23, P2-26, P1-59): `open` used to default to `true`, so the 46 callers that never
 * said (the portal's other forms) were armed for the whole life of the page whenever their fields
 * differed from an empty form, which after a save or a Discard they still did. `open` is now
 * REQUIRED, as in the HR copy: a guard can never be armed by a form nobody said was on screen, and
 * the scan at the end of this file fails when a call leaves it out.
 */
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  armUnloadWarning,
  hasUnsavedWork,
  useFormDirtyGuard,
} from '@/shared/hooks/use-form-dirty-guard'
import { browserAsks } from './_browser-asks'
import { portalSourceFiles, readPortalSource, withoutComments } from './_source-scan'

describe('hasUnsavedWork', () => {
  it('a closed sheet is never unsaved work, even when its form differs from its record', () => {
    expect(hasUnsavedWork({ open: false, isDirty: true })).toBe(false)
    expect(hasUnsavedWork({ open: false, isDirty: false })).toBe(false)
  })

  it('an open edited form is; an open form nobody has touched is not', () => {
    expect(hasUnsavedWork({ open: true, isDirty: true })).toBe(true)
    expect(hasUnsavedWork({ open: true, isDirty: false })).toBe(false)
  })
})

describe('armUnloadWarning', () => {
  it('listens only while there is unsaved work, and takes the listener off again', () => {
    const target = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
    const stop = armUnloadWarning({ open: true, isDirty: true }, target as unknown as Window)
    expect(target.addEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function))
    stop?.()
    expect(target.removeEventListener.mock.calls[0]).toEqual(target.addEventListener.mock.calls[0])

    for (const state of [
      { open: false, isDirty: true },
      { open: true, isDirty: false },
    ]) {
      const idle = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
      expect(armUnloadWarning(state, idle as unknown as Window)).toBeUndefined()
      expect(idle.addEventListener).not.toHaveBeenCalled()
    }
  })
})

describe('useFormDirtyGuard — the browser warning', () => {
  type Options = Parameters<typeof useFormDirtyGuard>[0]
  const guard = (props: Partial<Options>) =>
    renderHook((p: Options) => useFormDirtyGuard(p), {
      initialProps: { open: false, isDirty: false, onClose: vi.fn(), ...props },
    })

  // CHANGED ON PURPOSE (Task 8.13): this used to read "a caller that does not say whether it is open
  // behaves as it always did: asks while changed". That default is the bug — a caller that never says
  // was armed by every changed form, closed or not. `open` is required now (the type refuses the
  // call); this is the run-time half: a call that still leaves it out arms nothing.
  it('a call that leaves open out arms nothing, whatever the form holds', () => {
    const forgotten = (isDirty: boolean) => ({ isDirty, onClose: vi.fn() }) as unknown as Options
    const { rerender, unmount } = renderHook((p: Options) => useFormDirtyGuard(p), {
      initialProps: forgotten(false),
    })
    expect(browserAsks()).toBe(false)
    rerender(forgotten(true))
    expect(browserAsks()).toBe(false)
    unmount()
  })

  it('a closed sheet that still holds a changed form does not make the browser ask', () => {
    const { unmount } = guard({ open: false, isDirty: true })
    expect(browserAsks()).toBe(false)
    unmount()
  })

  it('asks while the sheet is open and changed, and stops when it closes or the work is saved', () => {
    const { rerender, unmount } = guard({ open: true, isDirty: true })
    expect(browserAsks()).toBe(true)
    // Closed without saving (or discarded): the form is off screen, nothing is being lost.
    rerender({ open: false, isDirty: true, onClose: vi.fn() })
    expect(browserAsks()).toBe(false)
    rerender({ open: true, isDirty: true, onClose: vi.fn() })
    expect(browserAsks()).toBe(true)
    // Saved.
    rerender({ open: true, isDirty: false, onClose: vi.fn() })
    expect(browserAsks()).toBe(false)
    unmount()
  })

  it('a caller that turns the browser warning off gets none', () => {
    const { unmount } = guard({ open: true, isDirty: true, warnOnBrowserUnload: false })
    expect(browserAsks()).toBe(false)
    unmount()
  })

  it('takes its listener off when the component goes away', () => {
    const { unmount } = guard({ open: true, isDirty: true })
    expect(browserAsks()).toBe(true)
    unmount()
    expect(browserAsks()).toBe(false)
  })
})

describe('useFormDirtyGuard — closing a sheet', () => {
  function setup(isDirty: boolean) {
    const onClose = vi.fn()
    const view = renderHook(() => useFormDirtyGuard({ open: true, isDirty, onClose }))
    return { onClose, ...view }
  }

  it('closes at once when nothing has changed', () => {
    const { result, onClose } = setup(false)
    act(() => result.current.guardedOnOpenChange(false))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(result.current.confirmOpen).toBe(false)
  })

  it('asks first when something has changed: nothing closes until the person says so', () => {
    const { result, onClose } = setup(true)
    act(() => result.current.guardedOnOpenChange(false))
    expect(onClose).not.toHaveBeenCalled()
    expect(result.current.confirmOpen).toBe(true)

    act(() => result.current.cancelDiscard())
    expect(result.current.confirmOpen).toBe(false)
    expect(onClose).not.toHaveBeenCalled()

    act(() => result.current.guardedOnOpenChange(false))
    act(() => result.current.confirmDiscard())
    expect(result.current.confirmOpen).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('opening is never guarded', () => {
    const { result, onClose } = setup(true)
    act(() => result.current.guardedOnOpenChange(true))
    expect(result.current.confirmOpen).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
  })
})

// ── Task 8.13: every call says whether its form is open ─────────────────────────────────────────────
//
// A source scan with the real scanner (`_source-scan.ts`: comments out, strings and templates kept), not
// a `toContain`: it finds each call's options object by balanced braces, so an `open` mentioned in a
// comment, in a string, or inside the `onClose` arrow function is not mistaken for the call's own key.

/** The end of the string or template literal that starts at `start` (its closing quote). */
function endOfString(code: string, start: number): number {
  for (let i = start + 1; i < code.length; i++) {
    if (code[i] === '\\') i++
    else if (code[i] === code[start]) return i
  }
  return code.length
}

/** What lies between the braces of the object literal that opens at `openBrace` (strings skipped). */
function objectBody(code: string, openBrace: number): string {
  let depth = 0
  for (let i = openBrace; i < code.length; i++) {
    const ch = code[i]
    if (ch === "'" || ch === '"' || ch === '`') i = endOfString(code, i)
    else if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) return code.slice(openBrace + 1, i)
  }
  return code.slice(openBrace + 1)
}

/** The properties of an object literal's body, split at the commas that are not inside anything. */
function topLevelProperties(body: string): string[] {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === "'" || ch === '"' || ch === '`') i = endOfString(body, i)
    else if ('{[('.includes(ch)) depth++
    else if ('}])'.includes(ch)) depth--
    else if (ch === ',' && depth === 0) {
      parts.push(body.slice(from, i))
      from = i + 1
    }
  }
  parts.push(body.slice(from))
  return parts.map((p) => p.trim()).filter(Boolean)
}

type GuardCall = { options: string; passesOpen: boolean; openIsLiteralTrue: boolean }

/**
 * Every call of `useFormDirtyGuard({ … })` in `code` (comments already taken out), whether its options
 * object has an `open` key of its own (`open,` or `open: …`), and whether that key's value is the
 * literal `true`. A spread (`{ ...options }`) is not proof that it passes `open`, and neither is an
 * argument that is not an object literal at all (`useFormDirtyGuard(options)`), so they count as not
 * passing it. The hook's own declaration, a function with a destructured parameter, is not a call.
 */
function guardCalls(code: string): GuardCall[] {
  const calls: GuardCall[] = []
  for (const match of code.matchAll(/\buseFormDirtyGuard\s*\(\s*(\{)?/g)) {
    if (/\bfunction\s+$/.test(code.slice(0, match.index))) continue
    if (!match[1]) {
      calls.push({
        options: '(not an object literal)',
        passesOpen: false,
        openIsLiteralTrue: false,
      })
      continue
    }
    const options = objectBody(code, match.index + match[0].length - 1)
    const open = topLevelProperties(options).find((p) => /^open\s*(:|$)/.test(p))
    calls.push({
      options: options.trim(),
      passesOpen: open !== undefined,
      openIsLiteralTrue: open !== undefined && /^open\s*:\s*true$/.test(open),
    })
  }
  return calls
}

/** Every portal source file that mentions the hook, by path relative to `portals/src`. */
function guardSources(): Record<string, string> {
  const sources: Record<string, string> = {}
  for (const file of portalSourceFiles()) {
    const source = readPortalSource(file)
    if (source.includes('useFormDirtyGuard')) sources[file] = source
  }
  return sources
}

/** The files of `sources` with a guard call that says `open: true` outright. */
function filesSayingOpenTrue(sources: Record<string, string>): string[] {
  return Object.entries(sources)
    .filter(([, source]) => guardCalls(withoutComments(source)).some((c) => c.openIsLiteralTrue))
    .map(([file]) => file)
    .sort()
}

describe('the guard is told whether its form is open (Task 8.13)', () => {
  it('the scan tells a call that leaves open out from one that passes it (it proves itself first)', () => {
    const passes = (code: string) => guardCalls(withoutComments(code)).map((c) => c.passesOpen)

    // Left out, in the shapes the portal writes it in.
    expect(passes('useFormDirtyGuard({ isDirty, onClose })')).toEqual([false])
    expect(
      passes(`const g = useFormDirtyGuard({
        isDirty: isDirty && !isSubmitting,
        onClose: () => { reset(); setOpen(false) },
      })`)
    ).toEqual([false])
    // Said, in the shapes the portal writes it in: shorthand, a value, an expression.
    expect(passes('useFormDirtyGuard({ open, isDirty, onClose })')).toEqual([true])
    expect(passes('useFormDirtyGuard({ isDirty, open: dialogOpen, onClose })')).toEqual([true])
    expect(passes('useFormDirtyGuard({ open: open && !handedOff,\n isDirty, onClose })')).toEqual([
      true,
    ])
    // The word "open" elsewhere in the call is not the key: a nested call, a string, a longer name.
    expect(passes('useFormDirtyGuard({ isDirty, onClose: () => setOpen(false) })')).toEqual([false])
    expect(passes("useFormDirtyGuard({ isDirty, onClose: () => log('open }') })")).toEqual([false])
    expect(passes('useFormDirtyGuard({ isDirty, openChange, onClose })')).toEqual([false])
    expect(passes('useFormDirtyGuard({ isDirty, onClose: () => ({ open: true }) })')).toEqual([
      false,
    ])
    // A spread proves nothing, and neither does an argument that is not written out.
    expect(passes('useFormDirtyGuard({ ...options })')).toEqual([false])
    expect(passes('useFormDirtyGuard(options)')).toEqual([false])
    // Importing or naming the hook is not calling it.
    expect(
      passes("import { useFormDirtyGuard } from '@/x'\ntype T = typeof useFormDirtyGuard")
    ).toEqual([])
    // A comment that shows the call is not a call; the hook's own declaration is not either.
    expect(
      passes('// useFormDirtyGuard({ isDirty })\n/* useFormDirtyGuard({ isDirty }) */')
    ).toEqual([])
    expect(passes('export function useFormDirtyGuard({ open, isDirty }: Options) {}')).toEqual([])
    // Several calls in one file are each judged.
    expect(passes('useFormDirtyGuard({ open, isDirty })\nuseFormDirtyGuard({ isDirty })')).toEqual([
      true,
      false,
    ])
  })

  it('every useFormDirtyGuard({ call passes open', () => {
    const offenders: string[] = []
    let calls = 0
    for (const [file, source] of Object.entries(guardSources())) {
      for (const call of guardCalls(withoutComments(source))) {
        calls++
        if (!call.passesOpen) offenders.push(file)
      }
    }
    // A scanner that found nothing would pass for the wrong reason.
    expect(calls).toBeGreaterThan(40)
    expect(offenders).toEqual([])
  })

  // Fix round 1. The scan above cannot tell a lazy `open: true` from a real expression, and `open: true`
  // is the very bug this task removes: a form that says it is always on screen is armed whenever its
  // fields look changed, closed or not. Exactly one form may say it, because it really has no closed
  // state: the Reconciliation tab mounts `ReconcileEntrySheet` only while an entry is being reconciled,
  // and its own sheet is a literal `open`. Every other form passes the sheet's or dialog's real open
  // state (or, as Plan Payment does, `open && !handedOver`).
  const ALWAYS_OPEN = ['features/insurance/components/reconcile-entry-sheet.tsx']

  it('only a form that exists solely while it is shown says open: true', () => {
    expect(filesSayingOpenTrue(guardSources())).toEqual(ALWAYS_OPEN)
  })

  it('the literal-true check fails on a second caller that says it (it proves itself first)', () => {
    const withASecond = {
      [ALWAYS_OPEN[0]]: 'useFormDirtyGuard({ open: true, isDirty, onClose })',
      'features/x/components/lazy-sheet.tsx':
        'const g = useFormDirtyGuard({\n  isDirty,\n  open: true,\n  onClose: () => close(),\n})',
    }
    expect(filesSayingOpenTrue(withASecond)).toEqual([
      ...ALWAYS_OPEN,
      'features/x/components/lazy-sheet.tsx',
    ])
    expect(filesSayingOpenTrue(withASecond)).not.toEqual(ALWAYS_OPEN)

    // Not the literal: a real expression, a shorthand, a longer word, `true` nested in another value, a comment.
    expect(
      filesSayingOpenTrue({
        a: 'useFormDirtyGuard({ open: dialogOpen, isDirty })',
        b: 'useFormDirtyGuard({ open, isDirty })',
        c: 'useFormDirtyGuard({ open: open && !handedOver, isDirty })',
        d: 'useFormDirtyGuard({ open: trueish, isDirty })',
        e: 'useFormDirtyGuard({ isDirty, onClose: () => ({ open: true }) })',
        f: '// useFormDirtyGuard({ open: true, isDirty })',
      })
    ).toEqual([])
  })

  it('the hook asks for open and gives it no default', () => {
    const hook = withoutComments(readPortalSource('shared/hooks/use-form-dirty-guard.ts'))
    expect(hook).toMatch(/\bopen: boolean\b/)
    expect(hook).not.toMatch(/\bopen\?\s*:/)
    expect(hook).not.toMatch(/\bopen\s*=\s*true\b/)
  })
})
