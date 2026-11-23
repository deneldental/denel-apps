/**
 * Task 8.10 (P2-02, OBS-7) — a button the server will refuse is not offered.
 *
 * Six controls were drawn for people who could not use them: the Documents tab's Delete (gated only by
 * `patients:update`, while the server asks `patients:delete`, `medical_records:delete` or `xrays:delete`
 * by what the item is), the ledger's "Archive invoice…", "Archive plan…" and "Delete plan…" (all
 * `payments:delete`), an expense row's Delete (`expenses:delete`), a lab case's "Delete Case"
 * (`labs:delete`), an X-ray's Delete (`xrays:delete`) and an ortho consent row's Upload (`create`) and
 * Delete (`ortho_consent:delete`). Neither the Receptionist nor the Doctor holds any delete, so each
 * was a button that only ever answered "Unauthorized". Each now asks the permission the server asks.
 *
 * The screens are real and the permission payload is the app's own (`PermissionsProvider`, read by the
 * real `useCan`); only the network is stubbed.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
vi.mock('@/features/clinical/use-clinical-preferences', () => ({
  useToothNotation: () => ({ toothLabel: (t: unknown) => String(t ?? '') }),
}))
// Neighbours that are not under test.
vi.mock('@/features/expenses/components/edit-expense-sheet', () => ({
  EditExpenseSheet: () => null,
}))
vi.mock('@/features/ortho-consent/components/upload-consent-dialog', () => ({
  UploadConsentDialog: () => null,
}))
vi.mock('@/lib/actions/ortho-consent', () => ({
  getOrthoConsentForms: vi.fn(),
  deleteConsentForm: vi.fn(),
}))
vi.mock('@/lib/loading-context', () => ({ useLoading: () => ({ setIsLoading: vi.fn() }) }))
// The expense detail reads whether the person is an administrator (its Edit lock) from this hook, which
// asks the server; it is not under test. Delete asks `useCan`, like every other gate here.
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ isAdmin: false, isLoading: false, hasPermission: () => false }),
}))

import { ExpenseDetailContent } from '@/features/expenses/components/expense-detail-content'
import { columns as expenseColumns } from '@/features/expenses/pages/columns'
import { LabCaseDetailDialog } from '@/features/labs/components/lab-case-detail-dialog'
import { ConsentFormViewer } from '@/features/ortho-consent/pages/consent-form-viewer'
import OrthoConsentPage from '@/features/ortho-consent/pages/index'
import { DocumentsTab } from '@/features/patient-media/components/documents-tab'
import { ArchivedTab } from '@/features/patients/components/archived-tab'
import { PatientLedgerTab } from '@/features/patients/components/patient-ledger-tab'
import XrayDetailPage from '@/features/xrays/pages/detail'
import { getOrthoConsentForms } from '@/lib/actions/ortho-consent'
import { api } from '@/lib/api-client'
import { type PermissionsPayload, PermissionsProvider } from '@/lib/permissions-context'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

type Granted = Record<string, string[]>

const payload = (permissions: Granted, isAdmin = false): PermissionsPayload => ({
  isAdmin,
  scopes: ['portal'],
  accessibleModules: Object.keys(permissions),
  permissions,
})

/** Render `ui` for someone who holds exactly `permissions` (or for an administrator). */
function renderAs(
  permissions: Granted,
  ui: ReactElement,
  options: { isAdmin?: boolean; initialRoute?: string } = {}
) {
  return renderWithRouter(
    <PermissionsProvider value={payload(permissions, options.isAdmin)}>{ui}</PermissionsProvider>,
    { initialRoute: options.initialRoute }
  )
}

/** Open a row's menu. */
async function openMenu(trigger: HTMLElement) {
  await userEvent.setup().click(trigger)
}

// ── 1. The Documents tab: Delete by what the item is ─────────────────────────

const doc = (id: string, notes: string, clinicalScope: boolean) => ({
  id,
  patientId: 'p-1',
  category: 'other',
  clinicalScope,
  fileName: `${id}.pdf`,
  fileUrl: `https://files.test/${id}.pdf`,
  fileSize: 1000,
  mimeType: 'application/pdf',
  notes,
  uploadedById: null,
  uploadedAt: '2026-11-01T09:00:00Z',
})
const photo = (id: string, notes: string, clinicalScope: boolean) => ({
  id,
  patientId: 'p-1',
  category: 'before',
  clinicalScope,
  imageUrl: `https://files.test/${id}.jpg`,
  thumbnailUrl: null,
  capturedAt: null,
  linkedRecordId: null,
  notes,
  uploadedById: null,
  uploadedAt: '2026-11-02T09:00:00Z',
})
const xray = {
  id: 'x-1',
  patientId: 'p-1',
  xrayTypeId: 't-1',
  origin: 'internal',
  toothNumber: null,
  imageUrl: 'https://files.test/x-1.jpg',
  thumbnailUrl: null,
  capturedAt: null,
  externalClinicName: null,
  externalCapturedDate: null,
  uploadedById: null,
  uploadedAt: '2026-11-03T09:00:00Z',
  notes: null,
  type: { id: 't-1', name: 'panoramic', displayName: 'Panoramic', description: null, active: true },
}

/** The five kinds of item the tab lists, each under a title of its own. */
const ITEMS = {
  'an ordinary document': 'Plain letter',
  'a clinical document': 'Clinical report',
  'an ordinary photo': 'Plain photo',
  'a clinical photo': 'Clinical photo',
  'an X-ray': 'Panoramic',
} as const
type Kind = keyof typeof ITEMS

function serveMedia() {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path === '/api/patient-media/documents/patient/p-1') {
      return {
        success: true,
        data: [
          doc('d-1', ITEMS['an ordinary document'], false),
          doc('d-2', ITEMS['a clinical document'], true),
        ],
      }
    }
    if (path === '/api/patient-media/photos/patient/p-1') {
      return {
        success: true,
        data: [
          photo('ph-1', ITEMS['an ordinary photo'], false),
          photo('ph-2', ITEMS['a clinical photo'], true),
        ],
      }
    }
    if (path === '/api/xrays/patient/p-1') return { success: true, data: [xray] }
    return { success: true, data: [] }
  }) as never)
}

/** Which of the five kinds offer Delete in their row menu, for someone who holds `permissions`. */
async function kindsOfferingDelete(permissions: Granted, canEdit = true): Promise<Kind[]> {
  serveMedia()
  renderAs(permissions, <DocumentsTab patientId="p-1" canEdit={canEdit} />)
  await screen.findByText(ITEMS['an ordinary document'])

  const offering: Kind[] = []
  for (const kind of Object.keys(ITEMS) as Kind[]) {
    // An X-ray's title is also its category, so the text is found twice: either is in the row.
    const row = screen.getAllByText(ITEMS[kind])[0].closest('tr') as HTMLElement
    await openMenu(within(row).getByRole('button', { name: 'Row actions' }))
    if (screen.queryByRole('menuitem', { name: 'Delete' })) offering.push(kind)
    // Close the menu before the next row's.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'View' })).toBeNull())
  }
  cleanup()
  return offering
}

// These three open every row's menu (up to twenty real Radix menus). They take 5-12 s alone and passed the
// 30 s default until a run of forty files shared one fork (30.3 s): a longer limit, not a lighter test.
const HEAVY = 120_000

describe('the Documents tab Delete', () => {
  it(
    'no Delete without patients:delete / medical_records:delete / xrays:delete, by item kind',
    async () => {
      const read = { patients: ['read', 'update'], medical_records: ['read'], xrays: ['read'] }
      // Holding the module's UPDATE is not enough, which is what the tab asked before.
      expect(await kindsOfferingDelete(read)).toEqual([])

      // An ordinary document or photo asks patients:delete…
      expect(await kindsOfferingDelete({ ...read, patients: ['read', 'delete'] })).toEqual([
        'an ordinary document',
        'an ordinary photo',
      ])
      // …a clinical one asks medical_records:delete…
      expect(await kindsOfferingDelete({ ...read, medical_records: ['read', 'delete'] })).toEqual([
        'a clinical document',
        'a clinical photo',
      ])
      // …and an X-ray asks xrays:delete.
      expect(await kindsOfferingDelete({ ...read, xrays: ['read', 'delete'] })).toEqual([
        'an X-ray',
      ])
    },
    HEAVY
  )

  it(
    'an administrator keeps Delete on every kind',
    async () => {
      serveMedia()
      renderAs({}, <DocumentsTab patientId="p-1" />, { isAdmin: true })
      await screen.findByText(ITEMS['an ordinary document'])
      for (const title of Object.values(ITEMS)) {
        const row = screen.getAllByText(title)[0].closest('tr') as HTMLElement
        await openMenu(within(row).getByRole('button', { name: 'Row actions' }))
        expect(screen.getByRole('menuitem', { name: 'Delete' }), title).toBeInTheDocument()
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
        await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'View' })).toBeNull())
      }
    },
    HEAVY
  )

  it(
    'does not wait for patients:update: whoever may delete an item still has the button',
    async () => {
      // The tab's `canEdit` is `patients:update`; it governs the upload form, not the Delete menu item.
      expect(await kindsOfferingDelete({ patients: ['read', 'delete'] }, false)).toEqual([
        'an ordinary document',
        'an ordinary photo',
      ])
    },
    HEAVY
  )
})

// ── 2. The ledger: Archive invoice…, Archive plan…, Delete plan… (payments:delete) ───────────────

const LEDGER = {
  patientName: 'Ama Mensah',
  walletBalance: 0,
  walletCreditTransactions: [],
  outstandingBalance: 15000,
  outstandingInvoices: [
    {
      id: 'inv-1',
      invoiceNumber: 'INV-0001',
      amount: 15000,
      paidAmount: 0,
      balance: 15000,
      status: 'issued',
      dueDate: null,
      description: null,
      type: 'one_time',
      createdAt: '2026-11-01T09:00:00Z',
    },
  ],
  planTotal: 0,
  invoices: [],
  completedPayments: [],
}
const PLAN = {
  id: 'plan-1',
  planNumber: 'PLAN-0001',
  type: 'flexible',
  status: 'activated',
  totalAmount: 100000,
  amountPerInstallment: null,
  paymentFrequency: 'monthly',
  invoices: [],
}

function serveLedger() {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path.endsWith('/ledger')) return { success: true, data: LEDGER }
    if (path.startsWith('/api/payment-plans/patient/')) return { success: true, data: [PLAN] }
    return { success: true, data: [] }
  }) as never)
}

/** The labels of the items in the "More options" menu of the first row of the open tab. */
async function ledgerMenuItems(permissions: Granted, tab?: string, isAdmin = false) {
  serveLedger()
  renderAs(permissions, <PatientLedgerTab patientId="pat-1" />, { isAdmin })
  if (tab) fireEvent.mouseDown(await screen.findByRole('tab', { name: tab }), { button: 0 })
  await openMenu(await screen.findByRole('button', { name: 'More options' }))
  const labels = (await screen.findAllByRole('menuitem')).map((item) => item.textContent?.trim())
  cleanup()
  return labels
}

describe('Archive invoice…', () => {
  it('hidden without the delete permission, shown with it', async () => {
    const without = await ledgerMenuItems({ payments: ['read', 'create', 'update'] })
    expect(without).toEqual(['View invoice', 'Print invoice'])

    const withIt = await ledgerMenuItems({ payments: ['read', 'delete'] })
    expect(withIt).toEqual(['View invoice', 'Print invoice', 'Archive invoice…'])

    expect(await ledgerMenuItems({}, undefined, true)).toContain('Archive invoice…')
  })
})

describe('Archive plan…', () => {
  it('hidden without the delete permission, shown with it', async () => {
    const without = await ledgerMenuItems(
      { payments: ['read', 'create', 'update'] },
      'Payment Plans'
    )
    expect(without).not.toContain('Archive plan…')
    // The plan's other actions are not touched by the gate.
    expect(without).toContain('View details')
    expect(without).toContain('Pause plan')

    expect(await ledgerMenuItems({ payments: ['read', 'delete'] }, 'Payment Plans')).toContain(
      'Archive plan…'
    )
    expect(await ledgerMenuItems({}, 'Payment Plans', true)).toContain('Archive plan…')
  })
})

describe('Delete plan…', () => {
  it('hidden without the delete permission, shown with it', async () => {
    const without = await ledgerMenuItems(
      { payments: ['read', 'create', 'update'] },
      'Payment Plans'
    )
    expect(without).not.toContain('Delete plan…')
    expect(without).toContain('View details')

    expect(await ledgerMenuItems({ payments: ['read', 'delete'] }, 'Payment Plans')).toContain(
      'Delete plan…'
    )
    expect(await ledgerMenuItems({}, 'Payment Plans', true)).toContain('Delete plan…')
  })
})

// ── 3. An expense row's Delete (expenses:delete) ─────────────────────────────

const EXPENSE = {
  id: 'e-1',
  date: '2026-11-10T00:00:00Z',
  category: 'supplies',
  amount: 5000,
  description: 'Gloves',
  paidTo: null,
  paymentMethod: 'cash',
  attachmentUrl: null,
  dailyReportId: null,
}

async function expenseMenuItems(permissions: Granted, isAdmin = false) {
  const actions = expenseColumns.find((c) => c.id === 'actions')
  const cell = actions?.cell as (context: unknown) => ReactElement
  renderAs(permissions, cell({ row: { original: EXPENSE } }), { isAdmin })
  await openMenu(screen.getByRole('button', { name: 'Open menu' }))
  const labels = (await screen.findAllByRole('menuitem')).map((item) => item.textContent?.trim())
  cleanup()
  return labels
}

describe('an expense row Delete', () => {
  it('hidden without the delete permission, shown with it', async () => {
    expect(await expenseMenuItems({ expenses: ['read', 'create', 'update'] })).toEqual([
      'View Details',
      'Edit',
    ])
    expect(await expenseMenuItems({ expenses: ['read', 'delete'] })).toEqual([
      'View Details',
      'Edit',
      'Delete',
    ])
    expect(await expenseMenuItems({}, true)).toContain('Delete')
  })
})

// ── 4. A lab case's "Delete Case" (labs:delete) ──────────────────────────────

const LAB_CASE = {
  id: 'c-1',
  caseNumber: 'LC-0001',
  status: 'draft',
  patientId: 'p-1',
  patient: { name: 'Ama Mensah' },
  serviceName: 'Crown',
  notes: null,
  photos: [],
  units: [],
}

async function deleteCaseButton(permissions: Granted, isAdmin = false) {
  vi.mocked(api.get).mockImplementation((async (path: string) =>
    path === '/api/labs/cases/c-1'
      ? { success: true, data: LAB_CASE }
      : { success: true, data: [] }) as never)
  renderAs(
    permissions,
    <LabCaseDetailDialog caseId="c-1" onClose={vi.fn()} onChanged={vi.fn()} />,
    {
      isAdmin,
    }
  )
  // The case has loaded once its number is drawn; the Close button is in the footer beside Delete.
  await screen.findByText('LC-0001')
  const present = screen.queryByRole('button', { name: /delete case/i }) !== null
  cleanup()
  return present
}

describe('a lab case Delete Case', () => {
  it('hidden without the delete permission, shown with it', async () => {
    expect(await deleteCaseButton({ labs: ['read', 'create', 'update'] })).toBe(false)
    expect(await deleteCaseButton({ labs: ['read', 'delete'] })).toBe(true)
    expect(await deleteCaseButton({}, true)).toBe(true)
  })
})

// ── 5. An X-ray's Delete on its own page (xrays:delete) ──────────────────────

async function xrayDeleteButton(permissions: Granted, isAdmin = false) {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path === '/api/xrays/x-1') {
      return {
        success: true,
        data: { ...xray, patient: { id: 'p-1', name: 'Ama Mensah' } },
      }
    }
    return { success: true, data: [] }
  }) as never)
  renderAs(
    permissions,
    <Routes>
      <Route path="/xrays/:id" element={<XrayDetailPage />} />
    </Routes>,
    { isAdmin, initialRoute: '/xrays/x-1' }
  )
  await screen.findByRole('heading', { name: 'Panoramic' })
  const present = screen.queryByRole('button', { name: 'Delete' }) !== null
  cleanup()
  return present
}

describe('an X-ray page Delete', () => {
  it('hidden without the delete permission, shown with it', async () => {
    // The page's other buttons are not under the gate: Print stays for everyone who can open it.
    expect(await xrayDeleteButton({ xrays: ['read', 'create', 'update'] })).toBe(false)
    expect(await xrayDeleteButton({ xrays: ['read', 'delete'] })).toBe(true)
    expect(await xrayDeleteButton({}, true)).toBe(true)
  })
})

// ── 6. An ortho consent row's Upload (create) and Delete (ortho_consent:delete) ──────────────────

const CONSENT_ROW = {
  id: 'o-1',
  patientId: 'FD-2611-0001',
  name: 'Ama Mensah',
  phone: null,
  email: null,
  profileImage: null,
  consentFormId: 'cf-1',
  consentFormUrl: 'https://files.test/consent.pdf',
  status: 'signed',
  uploadedAt: '2026-11-01T00:00:00Z',
  notes: null,
  createdAt: '2026-10-01T00:00:00Z',
}

async function consentRowButtons(permissions: Granted, isAdmin = false) {
  vi.mocked(getOrthoConsentForms).mockResolvedValue({ success: true, data: [CONSENT_ROW] } as never)
  renderAs(permissions, <OrthoConsentPage />, { isAdmin })
  await screen.findByText('Ama Mensah')
  const buttons = {
    upload: screen.queryByTitle('Upload consent form') !== null,
    delete: screen.queryByTitle('Delete consent form') !== null,
  }
  cleanup()
  return buttons
}

// Holding the module's UPDATE is not enough for either button: the server asks `create` and `delete`.
describe('an ortho consent row Upload', () => {
  // (Upload asks `create`, not `delete`; the title is the one every gate case in this file carries.)
  it('hidden without the delete permission, shown with it', async () => {
    expect((await consentRowButtons({ ortho_consent: ['read', 'update'] })).upload).toBe(false)
    expect((await consentRowButtons({ ortho_consent: ['read', 'delete'] })).upload).toBe(false)
    expect((await consentRowButtons({ ortho_consent: ['read', 'create'] })).upload).toBe(true)
    expect((await consentRowButtons({}, true)).upload).toBe(true)
  })
})

describe('an ortho consent row Delete', () => {
  it('hidden without the delete permission, shown with it', async () => {
    expect((await consentRowButtons({ ortho_consent: ['read', 'update'] })).delete).toBe(false)
    expect((await consentRowButtons({ ortho_consent: ['read', 'create'] })).delete).toBe(false)
    expect((await consentRowButtons({ ortho_consent: ['read', 'delete'] })).delete).toBe(true)
    expect((await consentRowButtons({}, true)).delete).toBe(true)
  })
})

// ── Fix round 1: the same controls on the screens beside the six ─────────────────────────────────
//
// The review found the gate stopped at the list: the expense DETAIL (the slide-over a row opens) kept its
// own red Delete, the consent VIEWER (the List's View button leads there) its own Upload / Replace, and the
// ledger's Archived sub-tab its Restore. Each asks what its route asks.

// ── 7. The expense detail's Delete (expenses:delete) ─────────────────────────

async function expenseDetailDelete(permissions: Granted, isAdmin = false) {
  renderAs(
    permissions,
    <ExpenseDetailContent expense={{ ...EXPENSE, createdAt: '2026-11-10T09:00:00Z' } as never} />,
    {
      isAdmin,
    }
  )
  // The Edit button is always there: the screen is drawn, only Delete is the gate's business.
  expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
  const present = screen.queryByRole('button', { name: 'Delete' }) !== null
  cleanup()
  return present
}

describe('an expense detail Delete', () => {
  it('hidden without the permission, shown with it', async () => {
    expect(await expenseDetailDelete({ expenses: ['read', 'create', 'update'] })).toBe(false)
    expect(await expenseDetailDelete({ expenses: ['read', 'delete'] })).toBe(true)
    expect(await expenseDetailDelete({}, true)).toBe(true)
  })
})

// ── 8. The consent viewer's Upload Consent Form and Replace Form (ortho_consent:create) ───────────

const SIGNED_FORM = { ...CONSENT_ROW }
const UNSIGNED_FORM = {
  ...CONSENT_ROW,
  status: 'pending',
  consentFormId: null,
  consentFormUrl: null,
}

async function viewerButton(
  form: typeof CONSENT_ROW | typeof UNSIGNED_FORM,
  name: string,
  permissions: Granted,
  isAdmin = false
) {
  renderAs(permissions, <ConsentFormViewer consentForm={form as never} onReload={vi.fn()} />, {
    isAdmin,
  })
  const present = screen.queryByRole('button', { name }) !== null
  cleanup()
  return present
}

describe('the consent viewer Upload Consent Form', () => {
  it('hidden without the permission, shown with it', async () => {
    const asked = (permissions: Granted, isAdmin = false) =>
      viewerButton(UNSIGNED_FORM, 'Upload Consent Form', permissions, isAdmin)
    // The doctor holds read and update: the server asks `create` (POST /api/ortho-consent and /process).
    expect(await asked({ ortho_consent: ['read', 'update'] })).toBe(false)
    expect(await asked({ ortho_consent: ['read', 'delete'] })).toBe(false)
    expect(await asked({ ortho_consent: ['read', 'create'] })).toBe(true)
    expect(await asked({}, true)).toBe(true)
  })
})

describe('the consent viewer Replace Form', () => {
  it('hidden without the permission, shown with it', async () => {
    const asked = (permissions: Granted, isAdmin = false) =>
      viewerButton(SIGNED_FORM, 'Replace Form', permissions, isAdmin)
    expect(await asked({ ortho_consent: ['read', 'update'] })).toBe(false)
    expect(await asked({ ortho_consent: ['read', 'delete'] })).toBe(false)
    expect(await asked({ ortho_consent: ['read', 'create'] })).toBe(true)
    expect(await asked({}, true)).toBe(true)
  })

  it('leaves the form itself readable to someone who may not replace it', async () => {
    renderAs(
      { ortho_consent: ['read', 'update'] },
      <ConsentFormViewer consentForm={SIGNED_FORM as never} onReload={vi.fn()} />
    )
    expect(screen.getByRole('button', { name: /view\/download consent form/i })).toBeInTheDocument()
    expect(screen.getByTitle('Consent Form')).toBeInTheDocument()
  })
})

describe('the consent viewer empty state', () => {
  it('says nothing about a template to download, and points to Upload only where the button is', async () => {
    // Task 8.16 removes the downloadable template from the app; the old sentence told the reader to
    // "download the template, have pages 1 and 5 filled and signed" (the Framada form's own pages).
    renderAs(
      { ortho_consent: ['read', 'create'] },
      <ConsentFormViewer consentForm={UNSIGNED_FORM as never} onReload={vi.fn()} />
    )
    expect(
      screen.getByText(
        'This patient has not submitted their ortho consent form yet. Have the signed form scanned and upload it here.'
      )
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/template|pages 1 and 5|download/i)
    cleanup()

    // Without the permission there is no button, so the sentence does not send the reader to one.
    renderAs(
      { ortho_consent: ['read', 'update'] },
      <ConsentFormViewer consentForm={UNSIGNED_FORM as never} onReload={vi.fn()} />
    )
    expect(
      screen.getByText('This patient has not submitted their ortho consent form yet.')
    ).toBeInTheDocument()
    expect(screen.queryByText(/upload it here/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Upload Consent Form' })).not.toBeInTheDocument()
  })
})

// ── 9. The ledger Archived sub-tab's Restore (payments:delete) ─────────────────────────────────────

const ARCHIVED_INVOICE = {
  id: 'inv-9',
  invoiceNumber: 'INV-0009',
  status: 'issued',
  total: 12000,
  archived: true,
  archivedAt: '2026-10-01T09:00:00Z',
  archivedBy: 'u-1',
}

async function archivedRowButtons(permissions: Granted, isAdmin = false, adminPropOnly = false) {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path === '/api/invoices/patient/pat-1/archived')
      return { success: true, data: [ARCHIVED_INVOICE] }
    return { success: true, data: [] }
  }) as never)
  // `isAdmin` is the tab's own prop (it governs the permanent delete); the permissions payload is the
  // app's (it governs Restore). They are told apart on purpose.
  renderAs(permissions, <ArchivedTab patientId="pat-1" isAdmin={adminPropOnly} />, { isAdmin })
  await screen.findByText('INV-0009')
  const row = screen.getByText('INV-0009').closest('tr') as HTMLElement
  const delet = within(row).getByRole('button', { name: /delete/i })
  const state = {
    restore: within(row).queryByRole('button', { name: /restore/i }) !== null,
    deleteDisabled: (delet as HTMLButtonElement).disabled,
  }
  cleanup()
  return state
}

describe('the ledger Archived tab Restore', () => {
  it('hidden without the permission, shown with it', async () => {
    // Unarchiving an invoice or a plan asks `payments:delete` (invoices.ts, payment-plans.ts).
    expect((await archivedRowButtons({ payments: ['read', 'create', 'update'] })).restore).toBe(
      false
    )
    expect((await archivedRowButtons({ payments: ['read', 'delete'] })).restore).toBe(true)
    expect((await archivedRowButtons({}, true)).restore).toBe(true)
  })

  it('leaves the permanent Delete beside it as it was: off unless the tab is told the person is an administrator', async () => {
    // Its own `disabled={!isAdmin}` (the admin password rule) is not the permission's business.
    expect(
      (await archivedRowButtons({ payments: ['read', 'delete'] }, false, false)).deleteDisabled
    ).toBe(true)
    expect((await archivedRowButtons({}, true, true)).deleteDisabled).toBe(false)
  })
})

// ── 10. The lab case dialog's update controls (labs:update) — found by the sweep ──────────────────
//
// Status buttons, the progress note, the photo Upload and each photo's trash all call routes that ask
// `labs:update` (`PATCH /api/labs/cases/:id`, `POST /cases/:id/photos`, `DELETE /api/labs/photos/:id`).
// The Doctor holds `labs:read` only ("Labs Viewer"), and the Labs page itself says so ("cannot submit
// updates"); the case PAGE already hides them (`isReadOnly`). The dialog drew them for everyone.

const LAB_CASE_WITH_PHOTO = {
  ...LAB_CASE,
  photos: [{ id: 'ph-1', photoUrl: 'https://files.test/a.jpg', photoType: 'prep' }],
}

async function labUpdateControls(permissions: Granted, isAdmin = false) {
  vi.mocked(api.get).mockImplementation((async (path: string) =>
    path === '/api/labs/cases/c-1'
      ? { success: true, data: LAB_CASE_WITH_PHOTO }
      : { success: true, data: [] }) as never)
  renderAs(
    permissions,
    <LabCaseDetailDialog caseId="c-1" onClose={vi.fn()} onChanged={vi.fn()} />,
    {
      isAdmin,
    }
  )
  await screen.findByText('LC-0001')
  const controls = {
    statusStep: screen.queryByRole('button', { name: 'Dispatched' }) !== null,
    progressNote: screen.queryByRole('button', { name: 'Add' }) !== null,
    photoUpload: screen.queryByRole('button', { name: 'Upload' }) !== null,
    photoDelete: screen.queryByRole('button', { name: 'Delete photo' }) !== null,
    // The case itself stays readable, whoever looks.
    caseShown: screen.queryByText('Crown') !== null && screen.queryByText('prep') !== null,
  }
  cleanup()
  return controls
}

describe('the lab case dialog update controls', () => {
  let doctor: Awaited<ReturnType<typeof labUpdateControls>>
  let reception: Awaited<ReturnType<typeof labUpdateControls>>
  let admin: Awaited<ReturnType<typeof labUpdateControls>>
  // Three renders of a real dialog: a longer wait than a hook's default, so a loaded machine cannot fail it.
  beforeAll(async () => {
    doctor = await labUpdateControls({ labs: ['read'] })
    reception = await labUpdateControls({ labs: ['read', 'create', 'update'] })
    admin = await labUpdateControls({}, true)
  }, 60_000)

  it('the status buttons: hidden without the permission, shown with it', () => {
    expect([doctor.statusStep, reception.statusStep, admin.statusStep]).toEqual([false, true, true])
  })

  it('the progress note: hidden without the permission, shown with it', () => {
    expect([doctor.progressNote, reception.progressNote, admin.progressNote]).toEqual([
      false,
      true,
      true,
    ])
  })

  it('the photo Upload: hidden without the permission, shown with it', () => {
    expect([doctor.photoUpload, reception.photoUpload, admin.photoUpload]).toEqual([
      false,
      true,
      true,
    ])
  })

  it('the photo trash: hidden without the permission, shown with it', () => {
    expect([doctor.photoDelete, reception.photoDelete, admin.photoDelete]).toEqual([
      false,
      true,
      true,
    ])
  })

  it('leaves the case readable for someone who may not change it', () => {
    expect([doctor.caseShown, reception.caseShown, admin.caseShown]).toEqual([true, true, true])
  })
})

// Fix round 1 (F3): while the case is on its way the dialog drew a skeleton and no title, which Radix
// reports ("`DialogContent` requires a `DialogTitle`") and a screen reader cannot name.
describe('the lab case dialog while the case loads', () => {
  it('has a title a screen reader can read', () => {
    vi.mocked(api.get).mockReturnValue(new Promise(() => {}) as never)

    renderAs(
      { labs: ['read'] },
      <LabCaseDetailDialog caseId="c-1" onClose={vi.fn()} onChanged={vi.fn()} />
    )

    expect(screen.getByRole('dialog', { name: 'Loading lab case' })).toBeInTheDocument()
  })
})
