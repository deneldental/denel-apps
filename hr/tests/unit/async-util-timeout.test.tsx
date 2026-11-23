// @vitest-environment jsdom
/**
 * The HR app's Testing Library setup waits up to 5 s for a `findBy*` / `waitFor` condition, not the
 * library's 1 s (T1, load flakes). `vitest.setup.ts` sets it; under a full parallel run a busy
 * machine can take longer than a second to render, and a test then failed although the condition
 * would have become true (seen in the portal's suite, 2026-10-30).
 *
 * The wait only lengthens for a condition that has not happened yet: a test whose condition is true
 * already returns at once, so no passing test is slower for it.
 */
import { getConfig } from '@testing-library/dom'
import { render, screen } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { describe, expect, it } from 'vitest'

function SavesSlowly() {
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSaved(true), 1300)
    return () => clearTimeout(timer)
  }, [])
  return <p>{saved ? 'Saved' : 'Saving'}</p>
}

describe('how long a test waits for the screen', () => {
  it('is 5 seconds, set for every jsdom test of the HR app by vitest.setup.ts', () => {
    expect(getConfig().asyncUtilTimeout).toBe(5000)
  })

  it('a condition that becomes true after 1.3 s is found (the library default of 1 s would give up)', async () => {
    render(<SavesSlowly />)

    expect(await screen.findByText('Saved')).toBeInTheDocument()
  })

  it('a condition that is true already is found at once', async () => {
    render(<p>Ready</p>)
    const started = Date.now()

    expect(await screen.findByText('Ready')).toBeInTheDocument()
    expect(Date.now() - started).toBeLessThan(500)
  })
})
