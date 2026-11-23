/**
 * The shared checkbox is easy to hit (fix batch F2b, UX-26).
 *
 * Its box is 16 px, and in the permission matrix it is the only clickable part of a 72 px cell. WCAG
 * 2.5.8 asks for a target of at least 24 px, and 44 px is the touch guideline. The box must not grow
 * (the layout of every table, form and matrix that uses it stays as it is), so the extra reach is an
 * invisible pseudo-element on the button itself: it adds nothing to the layout and is part of the
 * button for the pointer.
 *
 * A browser would measure it; this reads the classes the box carries and computes the reach from
 * them (a Tailwind step is 4 px), so nobody can shrink it unnoticed.
 */
import { Checkbox } from '@denel/ui/checkbox'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

/** Pixels for a Tailwind spacing step such as "3.5" (4 px per step). */
const px = (step: string) => Number(step) * 4

function reach(classes: string[], variant: string): number {
  const prefix = variant ? `${variant}after:-inset-` : 'after:-inset-'
  const found = classes.find((c) => c.startsWith(prefix))
  if (!found) throw new Error(`no ${prefix}* class`)
  return 16 + 2 * px(found.slice(prefix.length))
}

function classesOfBox(): string[] {
  render(<Checkbox aria-label="Read" />)
  return Array.from(screen.getByRole('checkbox').classList)
}

describe('the checkbox', () => {
  it('keeps its 16 px box: nothing in the layout changes', () => {
    const classes = classesOfBox()
    expect(classes).toContain('h-4')
    expect(classes).toContain('w-4')
    expect(classes).toContain('shrink-0')
  })

  it('reaches at least 24 px with a mouse and 44 px on a touch screen', () => {
    const classes = classesOfBox()
    expect(reach(classes, '')).toBeGreaterThanOrEqual(24)
    expect(reach(classes, 'pointer-coarse:')).toBeGreaterThanOrEqual(44)
  })

  it('the extra reach is an invisible pseudo-element of the button, not a wrapper', () => {
    const classes = classesOfBox()
    expect(classes).toContain('relative')
    expect(classes).toContain('after:absolute')
    expect(classes).toContain("after:content-['']")
  })

  it('still toggles when clicked, and a caller’s own classes still win', async () => {
    const onCheckedChange = vi.fn()
    render(<Checkbox aria-label="Write" className="h-5 w-5" onCheckedChange={onCheckedChange} />)
    const box = screen.getByRole('checkbox')

    await userEvent.setup().click(box)

    expect(onCheckedChange).toHaveBeenCalledWith(true)
    expect(Array.from(box.classList)).toContain('h-5')
    expect(Array.from(box.classList)).not.toContain('h-4')
  })
})
