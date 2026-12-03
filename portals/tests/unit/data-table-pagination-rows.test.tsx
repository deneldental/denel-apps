/**
 * Task 8.22-G (G-3b, P2-239) — the "Rows per page" box shows the page size the table is on.
 *
 * Seen live on Patient Records: the "Rows per page" select drew an empty box. The list starts on 25 rows,
 * the select offered 10, 20, 30, 40 and 50, and a Radix Select whose value matches none of its items draws
 * nothing. The shared pagination now lists the table's own page size beside the usual ones (in order, once),
 * so whatever a table starts on is what the box reads, and choosing another size still works.
 *
 * The pagination is real and so is the table behind it (TanStack); nothing is stubbed.
 */
import {
  type ColumnDef,
  getCoreRowModel,
  getPaginationRowModel,
  useReactTable,
} from '@tanstack/react-table'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { DataTablePagination } from '@/shared/components/data-table/data-table-pagination'
import { installRadixPolyfills } from './_service-lines-kit'

beforeAll(installRadixPolyfills)

// Stable references, as a real table's memoised data and columns are: a fresh array on every render makes the
// table reset its page on every render, which never settles.
const DATA: Array<{ id: string }> = []
const COLUMNS: ColumnDef<{ id: string }>[] = []

function Harness({ pageSize }: { pageSize: number }) {
  const table = useReactTable({
    data: DATA,
    columns: COLUMNS,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageIndex: 0, pageSize } },
  })
  return <DataTablePagination table={table} />
}

/** The "Rows per page" select: the only combobox of the pagination. */
const box = () => screen.getByRole('combobox')

/** Open the list and read the sizes it offers, in order. */
async function sizesOffered(): Promise<string[]> {
  fireEvent.click(box())
  return (await screen.findAllByRole('option')).map((o) => o.textContent ?? '')
}

describe('the Rows per page box', () => {
  it('reads 25 on a table that starts on 25 rows, as the Patient Records list does (it was empty)', () => {
    render(<Harness pageSize={25} />)

    expect(box()).toHaveTextContent('25')
  })

  it('lists 25 among the sizes, in order, beside the usual ones', async () => {
    render(<Harness pageSize={25} />)

    expect(await sizesOffered()).toEqual(['10', '20', '25', '30', '40', '50'])
  })

  it('a size outside the usual ones is shown and listed too, wherever it falls', async () => {
    render(<Harness pageSize={100} />)

    expect(box()).toHaveTextContent('100')
    expect(await sizesOffered()).toEqual(['10', '20', '30', '40', '50', '100'])
  })

  it('a table on one of the usual sizes still lists each once, with no extra entry', async () => {
    render(<Harness pageSize={10} />)

    expect(box()).toHaveTextContent('10')
    expect(await sizesOffered()).toEqual(['10', '20', '30', '40', '50'])
  })

  it('choosing another size changes the table, and the box then reads it', async () => {
    render(<Harness pageSize={25} />)

    await sizesOffered()
    // The table resets its page in a microtask after a size change: let it settle inside act.
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: '50' }))
    })

    expect(box()).toHaveTextContent('50')
  })

  it('after another size is chosen, the size the table started on stays listed, so a person can go back to it (review of G-3b, M-5)', async () => {
    render(<Harness pageSize={25} />)

    await sizesOffered()
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: '10' }))
    })
    expect(box()).toHaveTextContent('10')

    // 25 is not one of the usual sizes: it used to drop out of the list the moment another was chosen.
    expect(await sizesOffered()).toEqual(['10', '20', '25', '30', '40', '50'])

    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: '25' }))
    })
    expect(box()).toHaveTextContent('25')
  })
})
