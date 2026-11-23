/**
 * No leave-page prompt when nothing is unsaved (walk problem P1-28).
 *
 * `useFormDirtyGuard` armed a `beforeunload` listener as soon as the hook mounted, and a staff
 * page mounts four edit sheets at once. A closed sheet compares its empty form with the saved
 * record, so it counted as "dirty" and typing a new address in the browser prompted on every tab.
 * The guard now needs to be told whether its sheet is `open`, and warns only about work that is on
 * screen: an open form with changes.
 *
 * The HR app has no browser tests, so the decision and the arming are plain functions tested here;
 * the hook's own wiring is run against a stand-in for React (effects run at once, a fake window),
 * and the last test keeps a caller from forgetting `open`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  armUnloadWarning,
  hasUnsavedWork,
  useFormDirtyGuard,
} from '@/shared/hooks/use-form-dirty-guard'
import { withoutComments } from './_source'

// A stand-in for React, just enough to run the hook: state never changes, refs are plain objects,
// and every effect is collected so `mountGuard` can run it the way a mount would.
const harness = vi.hoisted(() => ({ effects: [] as Array<() => unknown> }))
vi.mock('react', () => ({
  useState: <T>(initial: T) => [initial, () => {}] as const,
  useRef: <T>(initial: T) => ({ current: initial }),
  useCallback: <T>(fn: T) => fn,
  useEffect: (effect: () => unknown) => {
    harness.effects.push(effect)
  },
}))

describe('hasUnsavedWork', () => {
  it('a closed sheet is never unsaved work, even when its form differs from the record', () => {
    expect(hasUnsavedWork({ open: false, isDirty: true })).toBe(false)
    expect(hasUnsavedWork({ open: false, isDirty: false })).toBe(false)
  })

  it('an open edited form is', () => {
    expect(hasUnsavedWork({ open: true, isDirty: true })).toBe(true)
  })

  it('an open form nobody has touched is not', () => {
    expect(hasUnsavedWork({ open: true, isDirty: false })).toBe(false)
  })
})

describe('useFormDirtyGuard', () => {
  function fakeWindow() {
    const target = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
    vi.stubGlobal('window', target)
    return target
  }

  /** Mount the hook the way React would: run its effects, and give back the unmount. */
  function mountGuard(options: Parameters<typeof useFormDirtyGuard>[0]) {
    harness.effects.length = 0
    // biome-ignore lint/correctness/useHookAtTopLevel: React is replaced by the stand-in above, so there is no component to call the hook from
    useFormDirtyGuard(options)
    const cleanups = harness.effects
      .map((effect) => effect())
      .filter((cleanup): cleanup is () => void => typeof cleanup === 'function')
    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  }

  afterEach(() => vi.unstubAllGlobals())

  it('a closed sheet whose form differs from its record arms nothing', () => {
    const target = fakeWindow()

    mountGuard({ open: false, isDirty: true, onClose: vi.fn() })

    expect(target.addEventListener).not.toHaveBeenCalled()
  })

  it('an open edited sheet warns before the page is left, and stops when it goes away', () => {
    const target = fakeWindow()

    const unmount = mountGuard({ open: true, isDirty: true, onClose: vi.fn() })

    expect(target.addEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function))
    unmount()
    expect(target.removeEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function))
  })

  it('a caller that turns the browser warning off gets none, open and edited or not', () => {
    const target = fakeWindow()

    mountGuard({ open: true, isDirty: true, onClose: vi.fn(), warnOnBrowserUnload: false })

    expect(target.addEventListener).not.toHaveBeenCalled()
  })
})

describe('armUnloadWarning', () => {
  function fakeWindow() {
    return { addEventListener: vi.fn(), removeEventListener: vi.fn() }
  }

  it('listens for the browser leaving only while there is unsaved work', () => {
    const target = fakeWindow()

    const stop = armUnloadWarning({ open: true, isDirty: true }, target as unknown as Window)

    expect(target.addEventListener).toHaveBeenCalledTimes(1)
    expect(target.addEventListener.mock.calls[0]?.[0]).toBe('beforeunload')
    expect(stop).toBeTypeOf('function')
  })

  it('takes the listener off again when the sheet closes or the work is saved', () => {
    const target = fakeWindow()
    const stop = armUnloadWarning({ open: true, isDirty: true }, target as unknown as Window)

    stop?.()

    expect(target.removeEventListener).toHaveBeenCalledTimes(1)
    expect(target.removeEventListener.mock.calls[0]).toEqual(target.addEventListener.mock.calls[0])
  })

  it('a closed sheet, or a form with nothing changed, listens for nothing', () => {
    for (const state of [
      { open: false, isDirty: true },
      { open: false, isDirty: false },
      { open: true, isDirty: false },
    ]) {
      const target = fakeWindow()
      const stop = armUnloadWarning(state, target as unknown as Window)
      expect(target.addEventListener, JSON.stringify(state)).not.toHaveBeenCalled()
      expect(stop).toBeUndefined()
    }
  })

  it('what it registers asks the browser to warn before leaving', () => {
    const target = fakeWindow()
    armUnloadWarning({ open: true, isDirty: true }, target as unknown as Window)
    const handler = target.addEventListener.mock.calls[0]?.[1] as (e: BeforeUnloadEvent) => void
    const event = { preventDefault: vi.fn(), returnValue: undefined as unknown }

    handler(event as unknown as BeforeUnloadEvent)

    expect(event.preventDefault).toHaveBeenCalled()
    expect(event.returnValue).toBe('')
  })
})

// ── Every caller says whether its sheet is open ──────────────────────────────

const HERE = dirname(fileURLToPath(import.meta.url))
const HR_SRC = resolve(HERE, '../../src')
const HOOK_FILE = 'shared/hooks/use-form-dirty-guard.ts'

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (/\.tsx?$/.test(name)) out.push(full)
  }
  return out
}

/** The argument text of every `useFormDirtyGuard(…)` call in `text`, with the line it starts on. */
function guardCalls(text: string): Array<{ line: number; args: string }> {
  const code = withoutComments(text)
  const calls: Array<{ line: number; args: string }> = []
  for (const match of code.matchAll(/\buseFormDirtyGuard\s*\(/g)) {
    const start = (match.index ?? 0) + match[0].length
    let depth = 1
    let end = start
    while (end < code.length && depth > 0) {
      if (code[end] === '(') depth++
      else if (code[end] === ')') depth--
      end++
    }
    calls.push({
      line: code.slice(0, match.index).split('\n').length,
      args: code.slice(start, end - 1),
    })
  }
  return calls
}

describe('every useFormDirtyGuard call in hr/src passes open', () => {
  it('the scan itself can read a call, with or without open', () => {
    const withOpen = 'const g = useFormDirtyGuard({\n  open,\n  isDirty,\n  onClose: () => x(),\n})'
    const withoutOpen = 'const g = useFormDirtyGuard({\n  isDirty: isDirty && !isSubmitting,\n})'
    expect(guardCalls(withOpen)).toHaveLength(1)
    expect(guardCalls(withOpen)[0]?.args).toMatch(/\bopen\b/)
    expect(guardCalls(withoutOpen)).toHaveLength(1)
    expect(guardCalls(withoutOpen)[0]?.args).not.toMatch(/\bopen\b/)
    expect(guardCalls('// pair it with useFormDirtyGuard() in the sheet')).toHaveLength(0)
  })

  it('no sheet or dialog warns about a reload without saying it is open', () => {
    const missing: string[] = []
    let calls = 0
    for (const file of sourceFiles(HR_SRC)) {
      const name = relative(HR_SRC, file).split(sep).join('/')
      if (name === HOOK_FILE) continue
      for (const call of guardCalls(readFileSync(file, 'utf8'))) {
        calls++
        // `open,` (shorthand) or `open: …`, as a property of the options object.
        if (!/[{,]\s*open\s*[:,}]/.test(call.args)) missing.push(`${name}:${call.line}`)
      }
    }
    expect(calls, 'the scan found no calls at all, so it is not looking').toBeGreaterThan(0)
    expect(missing).toEqual([])
  })
})
