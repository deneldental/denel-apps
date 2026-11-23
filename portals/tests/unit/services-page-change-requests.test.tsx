/**
 * Task 8.4, fix round 1 (review Minor 7) — the change-request review shows the X-ray type's NAME.
 *
 * A non-admin's edit of a service goes to an administrator as a change request, and since Task 8.4 the
 * X-ray type is one of the things that can be asked for. The review table printed the change as two raw
 * uuids ("6f1c… → 9b2e…"), at the very screen where approving it can be refused (the type already has a
 * price). The type's display name is shown instead, read from the X-ray types (the cache entry the
 * Services form and the X-ray screens share), and only when a request changes the type.
 *
 * The page is real; only the network, the permissions and the toasts are stubbed.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    permissions: {},
    menuItems: [],
    isAdmin: true,
    roleId: 'admin',
    roleName: 'Administrator',
    isLoading: false,
    error: null,
    hasPermission: () => true,
    canAccess: () => true,
    refetch: async () => {},
  }),
}))
vi.mock('@/lib/actions/services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/services')>()),
  getServices: vi.fn(),
  getPendingServices: vi.fn(),
}))
vi.mock('@/lib/actions/xray-types', () => ({ getXrayTypes: vi.fn() }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import ServicesPage from '@/features/services/pages'
import { getPendingServices, getServices } from '@/lib/actions/services'
import { getXrayTypes } from '@/lib/actions/xray-types'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const TYPES = [
  { id: 'type-1', name: 'periapical', displayName: 'Periapical', active: true },
  { id: 'type-2', name: 'panoramic', displayName: 'Panoramic', active: true },
]

/** A change request as `GET /api/services/pending` lists it. */
const request = (
  currentValue: Record<string, unknown>,
  requestedValue: Record<string, unknown>
) => ({
  id: 'req-1',
  serviceId: 'svc-1',
  labBaseServiceId: null,
  targetKind: 'service' as const,
  targetName: 'Periapical X-ray',
  requestType: 'update' as const,
  currentValue,
  requestedValue,
  status: 'pending' as const,
  createdAt: '2026-11-12T10:00:00.000Z',
})

beforeEach(() => {
  vi.mocked(getServices).mockResolvedValue({ success: true, data: [], count: 0 })
  vi.mocked(getXrayTypes).mockResolvedValue({ success: true, data: TYPES })
})
afterEach(() => vi.resetAllMocks())

/** Open the Pending tab and return the "From → To" text of the field with this label. */
async function diffOf(label: string) {
  const user = userEvent.setup()
  renderWithRouter(<ServicesPage />)
  await user.click(await screen.findByRole('tab', { name: /pending/i }))
  const field = await screen.findByText(label)
  return field.closest('div') as HTMLElement
}

describe('the change-request review: an X-ray type', () => {
  it("shows the X-ray type's name, not its id", async () => {
    vi.mocked(getPendingServices).mockResolvedValue({
      success: true,
      data: [request({ xrayTypeId: 'type-1' }, { xrayTypeId: 'type-2' })],
    })

    const diff = await diffOf('X-ray type')

    await waitFor(() => expect(diff).toHaveTextContent('Periapical → Panoramic'))
    expect(diff).not.toHaveTextContent('type-1')
    expect(diff).not.toHaveTextContent('type-2')
  })

  it('names a type that is being set for the first time, and a dash for none', async () => {
    vi.mocked(getPendingServices).mockResolvedValue({
      success: true,
      data: [request({ xrayTypeId: null }, { xrayTypeId: 'type-2' })],
    })

    const diff = await diffOf('X-ray type')

    await waitFor(() => expect(diff).toHaveTextContent('— → Panoramic'))
  })

  it('prints a type that can no longer be found as it was, not blank', async () => {
    vi.mocked(getPendingServices).mockResolvedValue({
      success: true,
      data: [request({ xrayTypeId: 'type-1' }, { xrayTypeId: 'type-gone' })],
    })

    const diff = await diffOf('X-ray type')

    await waitFor(() => expect(diff).toHaveTextContent('Periapical → type-gone'))
  })

  it('prints the ids as before when the X-ray types cannot be read', async () => {
    vi.mocked(getXrayTypes).mockResolvedValue({ success: false, error: 'Unauthorized' })
    vi.mocked(getPendingServices).mockResolvedValue({
      success: true,
      data: [request({ xrayTypeId: 'type-1' }, { xrayTypeId: 'type-2' })],
    })

    const diff = await diffOf('X-ray type')

    await waitFor(() => expect(getXrayTypes).toHaveBeenCalled())
    expect(diff).toHaveTextContent('type-1 → type-2')
  })

  it('reads the X-ray types only when a request changes the type', async () => {
    vi.mocked(getPendingServices).mockResolvedValue({
      success: true,
      data: [request({ amount: 10000 }, { amount: 12000 })],
    })

    const diff = await diffOf('Amount')

    expect(diff).toHaveTextContent('GHS 100.00 → GHS 120.00')
    expect(getXrayTypes).not.toHaveBeenCalled()
  })
})
