import type { LoginHolder } from '@denel/rbac'
import { type ApiResponse, api } from '@/lib/api-client'

export type SpecialistType = 'internal' | 'external'

export type Specialist = {
  id: string
  name: string
  /** Free-text specialisation label, e.g. "Orthodontist". PR-16. */
  specialty: string | null
  /** Avatar URL on DO Spaces. PR-16. */
  profileImage: string | null
  contactEmail: string | null
  /**
   * The address this specialist SIGNS IN with, when they have a login (null otherwise). Only the
   * detail response carries it. It is not the same field as `contactEmail` and cannot be changed
   * from the specialist screens (D17 / F48).
   */
  signInEmail?: string | null
  /**
   * Why Deactivate / Reactivate is not available to THIS viewer, in the server's own words — their
   * own account (deactivating suspends their login), or a login only an Administrator may manage —
   * or null. Only the detail response carries it; PATCH and DELETE refuse with the same sentence.
   */
  statusRefusal?: string | null
  contactPhone: string | null
  tin: string | null
  /**
   * The doctor's registration number, printed on their prescriptions (Task 8.16). Typed by an
   * administrator on this page; null or absent = not entered yet.
   */
  registrationNumber?: string | null
  specialistType: SpecialistType
  userId: string | null
  defaultCommissionRate: number
  withholdingTaxRate: number
  payoutMethod: string | null
  payoutAccountDetails: Record<string, unknown> | null
  /**
   * Google Calendar this doctor's appointments sync to. Null means the service
   * account auto-provisions one, or events fall back to the shared clinic
   * calendar. Set from the Calendar link tab on the specialist page.
   */
  gcalCalendarId: string | null
  isActive: boolean
  createdAt: string
  updatedAt: string
}

/** Redacted picker row from /api/specialists/directory — no payout intel. */
export type SpecialistDirectoryEntry = Pick<
  Specialist,
  | 'id'
  | 'name'
  | 'specialty'
  | 'profileImage'
  | 'specialistType'
  | 'defaultCommissionRate'
  | 'isActive'
>

export async function listSpecialists(opts?: { includeInactive?: boolean }) {
  const qs = opts?.includeInactive ? '?includeInactive=true' : ''
  const res = await api.get<Specialist[]>(`/api/specialists${qs}`)
  return { success: res.success, data: res.data ?? [], error: res.error }
}

/**
 * Active specialists for doctor-assignment dropdowns. Unlike `listSpecialists`
 * this only needs `payments:read`, so receptionists and doctors can attribute a
 * treatment line without holding the finance-scoped `specialists:read` grant.
 */
export async function listSpecialistDirectory() {
  const res = await api.get<SpecialistDirectoryEntry[]>('/api/specialists/directory')
  return { success: res.success, data: res.data ?? [], error: res.error }
}

export async function getSpecialist(id: string) {
  return api.get<Specialist>(`/api/specialists/${id}`)
}

export async function createSpecialist(input: {
  name: string
  specialty?: string | null
  profileImage?: string | null
  contactEmail?: string | null
  contactPhone?: string | null
  tin?: string | null
  specialistType?: SpecialistType
  userId?: string | null
  defaultCommissionRate?: number
  withholdingTaxRate?: number
  payoutMethod?: string | null
  payoutAccountDetails?: Record<string, unknown> | null
  /** When set on an internal specialist, the backend mints a user account,
   *  hashes the password, grants portal scope, assigns the `doctor` role, and
   *  links userId onto the new specialist row — all in one request.
   *
   *  No `pwaAccess`: doctors hold portal scope only and do no work from the
   *  Team app, so the backend no longer writes a pwa scope row at all. */
  password?: string
  portalAccess?: boolean
}) {
  return api.post<Specialist>('/api/specialists', input)
}

/** Active specialty options for the create form (lookup table). */
export async function listSpecialtyOptions() {
  return api.get<Array<{ id: string; name: string; displayName?: string | null }>>(
    '/api/lookups/specialties'
  )
}

export async function updateSpecialist(id: string, input: Partial<Specialist>) {
  return api.patch<Specialist>(`/api/specialists/${id}`, input)
}

export async function deactivateSpecialist(id: string) {
  return api.delete<Specialist>(`/api/specialists/${id}`)
}

/**
 * What changing a specialist's status did to their login, when the server says (the shape the staff
 * routes answer with, `login` beside `data`): `suspended` means they cannot sign in, and `heldBy` is
 * whose the closing is. Reactivating someone whose login stays closed is told to the person who did
 * it (UX-21).
 */
export interface SpecialistLoginOutcome {
  state: 'none' | 'suspended' | 'open'
  changed: boolean
  heldBy: LoginHolder | null
}

export async function reactivateSpecialist(id: string) {
  return api.patch<Specialist>(`/api/specialists/${id}`, { isActive: true }) as Promise<
    ApiResponse<Specialist> & { login?: SpecialistLoginOutcome }
  >
}

export type GrantedSpecialistLogin = {
  specialistId: string
  userId: string
  /** The employment record the login was linked to, when HR had already made one; null otherwise.
   *  Granting a login never creates one. */
  staffRowId: string | null
  specialist: Specialist
}

/**
 * Give an existing specialist a portal login (a `doctor` login, portal scope). Turns an external
 * specialist into an internal one in a single request — editing the Type field alone never could.
 * No employment record is created. The email is lowercased server-side.
 */
export async function grantSpecialistLogin(id: string, input: { email: string; password: string }) {
  return api.post<GrantedSpecialistLogin>(`/api/specialists/${id}/grant-login`, input)
}
