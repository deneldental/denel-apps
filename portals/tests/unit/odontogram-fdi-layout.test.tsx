/**
 * P2-145 — the case chart draws the lower jaw the way every FDI chart does.
 *
 * `react-odontogram` 0.5.6 numbered a quadrant by its place in its own list (`teeth-${index + 1}`) but
 * drew the third one at the picture's lower LEFT, so the lower row read 38…31 | 41…48 where an FDI chart
 * reads 48…41 | 31…38 (41 under 11, 46 under 16). Stored data, labels and the print were right; only the
 * side a tooth was drawn on was wrong. 0.6.0 gives every quadrant a prefix of its own.
 *
 * The case sheets' tests stand the library in, so this renders the REAL one: a downgrade, or an upgrade
 * that numbers the quadrants differently again, fails here. jsdom has no layout, so it reads the structure
 * the library draws: four quadrant groups under the svg, each wrapping the teeth of one quadrant, placed
 * by the mirroring in its `transform` (mirrored in x = the right half of the picture, mirrored in y =
 * the lower row).
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { Odontogram, type OdontogramProps } from 'react-odontogram'
import { describe, expect, it, vi } from 'vitest'

type Corner = 'upper-left' | 'upper-right' | 'lower-left' | 'lower-right'

/** Both drawings the library has: the default, and the one the case sheets ask for (`layout="square"`). */
const LAYOUTS: Array<{ label: string; props: OdontogramProps }> = [
  { label: 'default props', props: {} },
  { label: 'layout="square" (the case sheets)', props: { layout: 'square' } },
]

/** The FDI numbers of one quadrant: 11-18, 21-28, 31-38 or 41-48. */
const quadrant = (digit: number) => Array.from({ length: 8 }, (_, i) => `${digit}${i + 1}`)

/** Where a quadrant group sits in the picture, from the mirroring in its `transform`. */
function cornerOf(group: Element): Corner {
  const transform = group.getAttribute('transform') ?? ''
  const scale = /scale\(\s*(-?[0-9.]+)\s*,\s*(-?[0-9.]+)\s*\)/.exec(transform)
  const mirroredInX = scale !== null && Number(scale[1]) < 0
  const mirroredInY = scale !== null && Number(scale[2]) < 0
  return `${mirroredInY ? 'lower' : 'upper'}-${mirroredInX ? 'right' : 'left'}`
}

/** The FDI number a tooth's `teeth-NN` class names. */
function fdiOf(tooth: Element): string {
  const name = Array.from(tooth.classList).find((c) => /^teeth-[0-9]{2}$/.test(c))
  return name ? name.slice('teeth-'.length) : `(no tooth class: ${tooth.getAttribute('class')})`
}

/** The quadrant groups under the chart's svg and, for each corner of the picture, the teeth it holds. */
function chartByCorner(container: HTMLElement) {
  const groups = Array.from(container.querySelectorAll('svg.Odontogram > g'))
  const teethAt: Partial<Record<Corner, string[]>> = {}
  for (const group of groups) {
    teethAt[cornerOf(group)] = Array.from(group.children)
      .map(fdiOf)
      .sort((a, b) => Number(a) - Number(b))
  }
  return { groups, teethAt }
}

/** The corner of the picture a tooth (by FDI number) is drawn in; a message, not an element, when it is missing. */
function cornerOfTooth(container: HTMLElement, fdi: string): string {
  const group = container.querySelector(`.teeth-${fdi}`)?.parentElement
  return group ? cornerOf(group) : `(tooth ${fdi} is not drawn)`
}

describe.each(LAYOUTS)('the chart with $label', ({ props }) => {
  it('draws 11-18 upper left, 21-28 upper right, 41-48 lower left and 31-38 lower right', () => {
    const { container } = render(<Odontogram {...props} />)
    const { groups, teethAt } = chartByCorner(container)

    // Four groups, one in each corner: a scan that found fewer would pass for the wrong reason.
    expect(groups).toHaveLength(4)
    expect(Object.keys(teethAt).sort()).toEqual([
      'lower-left',
      'lower-right',
      'upper-left',
      'upper-right',
    ])

    expect(teethAt['upper-left']).toEqual(quadrant(1))
    expect(teethAt['upper-right']).toEqual(quadrant(2))
    // The reversal this guards against: the lower row read 38…31 | 41…48.
    expect(teethAt['lower-left']).toEqual(quadrant(4))
    expect(teethAt['lower-right']).toEqual(quadrant(3))
  })

  it('puts tooth 46 in the lower-left group and tooth 36 in the lower-right one', () => {
    const { container } = render(<Odontogram {...props} />)

    expect(cornerOfTooth(container, '46')).toBe('lower-left')
    expect(cornerOfTooth(container, '36')).toBe('lower-right')
    // The first molars sit under 16 and 26: the same side of the picture as the upper teeth above them.
    expect(cornerOfTooth(container, '16')).toBe('upper-left')
    expect(cornerOfTooth(container, '26')).toBe('upper-right')
  })

  it('still offers every tooth by its FDI name', () => {
    render(<Odontogram {...props} />)

    expect(screen.getByRole('option', { name: 'Tooth 46' })).toBeInTheDocument()
    expect(screen.getAllByRole('option')).toHaveLength(32)
  })

  // What the case sheets rely on, unchanged by the upgrade: `onChange` reports the tooth in FDI, and
  // a condition is painted on the tooth whose id is `teeth-<FDI>`.
  it('reports a clicked tooth as FDI', () => {
    const onChange = vi.fn()
    render(<Odontogram {...props} onChange={onChange} />)

    fireEvent.click(screen.getByRole('option', { name: 'Tooth 46' }))

    expect(onChange).toHaveBeenCalledTimes(1)
    const [selected] = onChange.mock.calls[0] as [Array<{ id: string; notations: { fdi: string } }>]
    expect(selected.map((tooth) => [tooth.id, tooth.notations.fdi])).toEqual([['teeth-46', '46']])
  })

  it('paints a condition marked on teeth-46 on the tooth drawn lower left', () => {
    const { container } = render(
      <Odontogram
        {...props}
        teethConditions={[
          { label: 'Caries', teeth: ['teeth-46'], fillColor: '#f97316', outlineColor: '#c2410c' },
        ]}
      />
    )

    const painted = Array.from(container.querySelectorAll('[data-colored="true"]')).map((path) =>
      path.parentElement ? fdiOf(path.parentElement) : '(no tooth)'
    )
    expect(painted).toEqual(['46'])
    expect(cornerOfTooth(container, painted[0])).toBe('lower-left')
  })
})
