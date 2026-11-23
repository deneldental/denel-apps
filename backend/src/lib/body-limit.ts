// The largest request body each route accepts. One definition shared by the
// size guard in app.ts (which checks Content-Length) and the private-file layer
// (which reads bodies, so it enforces the same limit on bodies sent without one).

import { LIMITS } from './constants'

/** Routes that take file uploads, on top of everything under /api/upload. */
const UPLOAD_ROUTES = new Set([
  '/api/integrations/branding/logo',
  '/api/patient-portal/avatar',
  '/api/kiosk/xrays/upload',
  // A scanned consent form (Task 8.16): the dialog promises up to 10 MB, and a two-page scan is often over
  // the 1 MB a JSON body is held to. The route's own check (`uploadProfiles.pdf`) takes up to 25 MB.
  '/api/ortho-consent/process',
  // Five more signed-in doors that take a file or a long import (final review, found by the Task 8.16
  // fix round): a receipt photo, a signed scan, an avatar or a month of attendance is routinely over the
  // 1 MB a JSON body is held to, and the answer was a bare "Payload too large". Each is permission-gated;
  // the public registration CV door (`/api/staff-registration`) stays on the general limit on purpose.
  '/api/documents/instances/upload',
  '/api/staff-portal/avatar',
  '/api/staff/attendance/upload',
  '/api/ledger-adjustments/expense-bulk',
  '/api/ledger-adjustments/payment-bulk',
  '/api/financials/import',
])

export function bodyLimitFor(path: string): number {
  return path.startsWith('/api/upload') || UPLOAD_ROUTES.has(path)
    ? LIMITS.BODY_SIZE_UPLOAD
    : LIMITS.BODY_SIZE_GENERAL
}
