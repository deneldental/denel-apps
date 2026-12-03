/**
 * Task 8.22-F-2(a) (P2-228) — the patient's Estimates & Plans list says what each row IS.
 *
 * The list reads every one-time invoice of the patient (`GET /api/estimates/patient/:id`), and it named all of
 * them "Estimate INV-…": the consultation fee paid at check-in, the X-ray charge ("X-ray: Periapical X-ray"), and
 * the estimate itself. The estimate the doctor had made from the day list read "draft" with a "Send to reception"
 * button although the day list said it was with reception.
 *
 * The rows carry no field that names their kind or says whether a draft was ever given to reception (the clinical
 * list is pinned to a short set of keys on purpose), so each row is named from what it does carry: a draft is an
 * estimate, an invoice that has been issued is an invoice, and the X-ray charge is the one the server writes with
 * the description "X-ray: <name>". A draft's chip says only what is true of EVERY draft: it has not been confirmed
 * ("Not yet confirmed"); the first version said "Sent to reception", which is false of a draft of a cancelled visit
 * (on no list) and of the remainder draft reception's own split leaves behind. The "Send to reception" button waited
 * for a field the list never sends, so it could never appear, and it is gone (fix round 1, I-1).
 */
import { render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const perms = vi.hoisted(() => ({ held: new Set<string>() }))

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    permissions: {},
    menuItems: [],
    isAdmin: false,
    roleId: 'doctor',
    roleName: 'Doctor',
    isLoading: false,
    error: null,
    hasPermission: (module: string, action: string) => perms.held.has(`${module}:${action}`),
    canAccess: () => true,
    refetch: async () => {},
  }),
}))
vi.mock('@/features/activity/components/create-estimate-sheet', () => ({
  CreateEstimateSheet: () => null,
}))

import { PatientEstimatesTab } from '@/features/patient-cases/components/patient-estimates-tab'
import { api } from '@/lib/api-client'

const row = (over: Record<string, unknown> = {}) => ({
  id: 'inv-a',
  invoiceNumber: 'INV-2026-00018',
  description: null,
  note: null,
  status: 'draft',
  total: 52500,
  createdAt: '2026-11-25T11:44:00.000Z',
  ...over,
})

function show(rows: Array<Record<string, unknown>>) {
  vi.mocked(api.get).mockImplementation((async (url: string) => {
    if (url.startsWith('/api/patients/')) return { success: true, data: { name: 'Esi Appiah' } }
    if (url.startsWith('/api/estimates/patient/')) return { success: true, data: rows }
    return { success: false, error: `unexpected GET ${url}` }
  }) as never)
  render(<PatientEstimatesTab patientId="p-1" />)
}

/** The table row that holds an invoice number. */
const rowOf = async (invoiceNumber: string) =>
  (await screen.findByText(invoiceNumber)).closest('tr') as HTMLElement

beforeEach(() => {
  perms.held = new Set(['estimates:read', 'estimates:create', 'estimates:update'])
})
afterEach(() => vi.resetAllMocks())

describe('what each row of the list is', () => {
  it('a draft is an estimate, and its chip says it is not yet confirmed', async () => {
    show([row()])

    const line = await rowOf('INV-2026-00018')
    expect(within(line).getByText('Estimate INV-2026-00018')).toBeInTheDocument()
    expect(within(line).getByText('Not yet confirmed')).toBeInTheDocument()
    // Not "Sent to reception": the list cannot tell whether this draft ever reached reception.
    expect(within(line).queryByText(/sent to reception/i)).not.toBeInTheDocument()
    expect(within(line).queryByText(/^draft$/i)).not.toBeInTheDocument()
  })

  it('every other status keeps the words the invoice screens use, and "Not yet confirmed" is the draft’s alone', async () => {
    show([
      row({ id: '1', invoiceNumber: 'INV-0001', status: 'draft' }),
      row({ id: '2', invoiceNumber: 'INV-0002', status: 'issued' }),
      row({ id: '3', invoiceNumber: 'INV-0003', status: 'partially_paid' }),
      row({ id: '4', invoiceNumber: 'INV-0004', status: 'paid' }),
      row({ id: '5', invoiceNumber: 'INV-0005', status: 'void' }),
      row({ id: '6', invoiceNumber: 'INV-0006', status: 'written_off' }),
    ])
    await screen.findByText('INV-0001')

    const chip = async (invoiceNumber: string) =>
      (await rowOf(invoiceNumber)).querySelector('span.rounded-full')?.textContent
    expect(await chip('INV-0001')).toBe('Not yet confirmed')
    expect(await chip('INV-0002')).toBe('Issued')
    expect(await chip('INV-0003')).toBe('Partially paid')
    expect(await chip('INV-0004')).toBe('Paid')
    expect(await chip('INV-0005')).toBe('Void')
    expect(await chip('INV-0006')).toBe('Written off')
    expect(screen.getAllByText('Not yet confirmed')).toHaveLength(1)
  })

  it('the consultation fee paid at check-in is an invoice, not an estimate', async () => {
    show([row({ id: 'inv-fee', invoiceNumber: 'INV-2026-00015', status: 'paid', total: 10000 })])

    const line = await rowOf('INV-2026-00015')
    expect(within(line).getByText('Invoice INV-2026-00015')).toBeInTheDocument()
    expect(within(line).getByText('Paid')).toBeInTheDocument()
    expect(within(line).queryByText(/estimate/i)).not.toBeInTheDocument()
  })

  it('an invoice that was issued is an invoice, in the words the invoice screens use', async () => {
    show([row({ id: 'inv-b', invoiceNumber: 'INV-2026-00021', status: 'partially_paid' })])

    const line = await rowOf('INV-2026-00021')
    expect(within(line).getByText('Invoice INV-2026-00021')).toBeInTheDocument()
    expect(within(line).getByText('Partially paid')).toBeInTheDocument()
  })

  it('the X-ray charge is an X-ray charge, and says which X-ray', async () => {
    show([
      row({
        id: 'inv-x',
        invoiceNumber: 'INV-2026-00017',
        description: 'X-ray: Periapical X-ray',
        status: 'issued',
        total: 4000,
      }),
    ])

    const line = await rowOf('INV-2026-00017')
    expect(within(line).getByText('X-ray charge: Periapical X-ray')).toBeInTheDocument()
    expect(within(line).queryByText(/estimate/i)).not.toBeInTheDocument()
    expect(within(line).getByText('Issued')).toBeInTheDocument()
  })

  it('an X-ray charge whose description names no X-ray still reads "X-ray charge"', async () => {
    show([
      row({
        id: 'inv-x',
        invoiceNumber: 'INV-2026-00030',
        description: 'X-ray:',
        status: 'issued',
      }),
    ])

    const line = await rowOf('INV-2026-00030')
    expect(within(line).getByText('X-ray charge')).toBeInTheDocument()
  })

  it('an invoice with words of its own keeps them, and an old estimate keeps the note it was given', async () => {
    show([
      row({
        id: 'inv-c',
        invoiceNumber: 'INV-2026-00040',
        description: 'Whitening kit',
        status: 'paid',
      }),
      row({
        id: 'inv-d',
        invoiceNumber: 'INV-2026-00041',
        description: 'Crown on 36',
        status: 'draft',
      }),
    ])

    expect(within(await rowOf('INV-2026-00040')).getByText('Whitening kit')).toBeInTheDocument()
    expect(within(await rowOf('INV-2026-00041')).getByText('Crown on 36')).toBeInTheDocument()
  })

  it('the doctor’s note still shows under the title of the row it is on', async () => {
    show([row({ note: 'Anxious patient, offer sedation' })])

    const line = await rowOf('INV-2026-00018')
    expect(within(line).getByText('Anxious patient, offer sedation')).toBeInTheDocument()
  })

  it('a row for every kind, together, each with its own words', async () => {
    show([
      row({ id: '1', invoiceNumber: 'INV-0001', status: 'draft' }),
      row({ id: '2', invoiceNumber: 'INV-0002', status: 'paid' }),
      row({
        id: '3',
        invoiceNumber: 'INV-0003',
        status: 'issued',
        description: 'X-ray: Panoramic (OPG)',
      }),
    ])
    await screen.findByText('INV-0001')

    expect(screen.getByText('Estimate INV-0001')).toBeInTheDocument()
    expect(screen.getByText('Invoice INV-0002')).toBeInTheDocument()
    expect(screen.getByText('X-ray charge: Panoramic (OPG)')).toBeInTheDocument()
    expect(screen.queryByText('Estimate INV-0002')).not.toBeInTheDocument()
    expect(screen.queryByText('Estimate INV-0003')).not.toBeInTheDocument()
  })
})

// Fix round 1 (I-1): the button, its `sentToReception` field and the call it made are gone. A draft is on
// reception's list the moment it exists, so there is nothing for the doctor to send; the route stays for API users.
describe('no "Send to reception" button', () => {
  it('a draft has no button, even for someone who may create and update estimates', async () => {
    show([row()])
    await rowOf('INV-2026-00018')

    expect(screen.queryByRole('button', { name: /send to reception/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/send to reception/i)).not.toBeInTheDocument()
  })

  it('an invoice that was issued has none either', async () => {
    show([row({ status: 'issued' })])
    await rowOf('INV-2026-00018')

    expect(screen.queryByRole('button', { name: /send to reception/i })).not.toBeInTheDocument()
  })

  it('opening the list sends nothing to the server', async () => {
    show([row()])
    await rowOf('INV-2026-00018')

    expect(api.post).not.toHaveBeenCalled()
  })

  it('the table has no Action column any more (it held only that button)', async () => {
    show([row()])
    await rowOf('INV-2026-00018')

    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Date',
      'Invoice #',
      'Description',
      'Status',
      'Amount',
    ])
  })
})
