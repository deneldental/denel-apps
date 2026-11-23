/**
 * The largest body each route accepts — shared by the size guard and the
 * private-file layer, so both refuse at the same point.
 */
import { describe, expect, it } from 'vitest'
import { bodyLimitFor } from '../../src/lib/body-limit'
import { LIMITS } from '../../src/lib/constants'

describe('bodyLimitFor', () => {
  it.each([
    '/api/upload',
    '/api/upload/expense',
    '/api/integrations/branding/logo',
    '/api/patient-portal/avatar',
    '/api/kiosk/xrays/upload',
    // The scanned consent form (Task 8.16). The dialog says "up to 10 MB" and checks it, so the route
    // must take a scan of that size: a two-page scan is often over the 1 MB a JSON body is held to.
    '/api/ortho-consent/process',
    // Five more signed-in doors that take a file or a long import (final review).
    '/api/documents/instances/upload',
    '/api/staff-portal/avatar',
    '/api/staff/attendance/upload',
    '/api/ledger-adjustments/expense-bulk',
    '/api/ledger-adjustments/payment-bulk',
    '/api/financials/import',
  ])('allows uploads on %s', (path) => {
    expect(bodyLimitFor(path)).toBe(LIMITS.BODY_SIZE_UPLOAD)
  })

  it.each([
    '/api/patients/1',
    '/api/settings/import',
    '/api/documents/templates',
    // The consent page's other calls carry JSON, not a file.
    '/api/ortho-consent',
    '/api/ortho-consent/patient-1/delete',
    // The other calls of those pages carry JSON, and the PUBLIC registration door (an unauthenticated
    // CV upload) keeps the small limit on purpose.
    '/api/ledger-adjustments/expense',
    '/api/documents/instances',
    '/api/staff-registration',
    '/api/staff-registration/submit',
  ])('keeps the general limit on %s', (path) => {
    expect(bodyLimitFor(path)).toBe(LIMITS.BODY_SIZE_GENERAL)
  })

  it('holds a scan up to the ceiling the dialog promises (10 MB) and the route’s own check (25 MB)', () => {
    const TEN_MB = 10 * 1024 * 1024
    expect(bodyLimitFor('/api/ortho-consent/process')).toBeGreaterThanOrEqual(TEN_MB)
    // And the general limit, which used to apply, was below it.
    expect(LIMITS.BODY_SIZE_GENERAL).toBeLessThan(TEN_MB)
  })
})
