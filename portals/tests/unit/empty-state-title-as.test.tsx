/**
 * Task 8.20-B3, fix round 1 (review M-3a) — `EmptyState` can draw its title as a heading.
 *
 * The title was always a `<p>`, so a route whose only content is an empty state (the patient record that is
 * not available) had no heading for assistive technology. `titleAs` is an OPTIONAL choice of element
 * (`p` by default, or `h1` to `h3`), with the same classes, so every existing caller is drawn exactly as before.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { EmptyState } from '@/shared/components/empty-state'

const TITLE_CLASSES = ['text-sm', 'font-medium', 'text-foreground']

describe('EmptyState title element', () => {
  it('is a paragraph when nothing is asked, as it has always been', () => {
    render(<EmptyState title="No staff yet" description="Add your first staff member." />)

    const title = screen.getByText('No staff yet')
    expect(title.tagName).toBe('P')
    expect(title.className.split(/\s+/)).toEqual(expect.arrayContaining(TITLE_CLASSES))
    // No heading appears for the callers that did not ask for one.
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
  })

  it.each([
    ['h1', 1],
    ['h2', 2],
    ['h3', 3],
  ] as const)('titleAs="%s" draws the title as a level-%i heading, in the same classes', (tag, level) => {
    render(<EmptyState title="Nothing here" titleAs={tag} />)

    const heading = screen.getByRole('heading', { level, name: 'Nothing here' })
    expect(heading.tagName).toBe(tag.toUpperCase())
    expect(heading.className.split(/\s+/)).toEqual(expect.arrayContaining(TITLE_CLASSES))
  })

  it('titleAs="p" is the default spelled out', () => {
    render(<EmptyState title="Nothing here" titleAs="p" />)

    expect(screen.getByText('Nothing here').tagName).toBe('P')
  })

  it('draws the description and the action exactly as without it', () => {
    const onClick = vi.fn()
    render(
      <EmptyState
        title="Nothing here"
        titleAs="h1"
        description="It may be somewhere else."
        action={{ label: 'Go back', onClick }}
      />
    )

    expect(screen.getByText('It may be somewhere else.').tagName).toBe('P')
    expect(screen.getByRole('button', { name: 'Go back' })).toBeInTheDocument()
  })
})
