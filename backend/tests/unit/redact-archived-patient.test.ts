/**
 * Task 8.20-B2b, review item M-2 of B1 — an ARCHIVED patient on a MONEY row shows a non-administrator its
 * name and its printed code, and nothing else.
 *
 * The owner's rule (2026-11-23): an archived patient is visible only to an Administrator. Money rows are the
 * one place the patient's NAME stays (ruling 3: the till and the ledger must reconcile, so the payments table,
 * an invoice, a plan keep showing who it was for). But `GET /api/payments` and `GET /api/invoices/:id` sent the
 * WHOLE patient row with each, so a receptionist read an archived patient's phone, date of birth, address,
 * guardian and the `archived`, `archivedAt` and `archivedBy` flags themselves: the record the 404 hides, and
 * the word "archived" with it. `redactArchivedPatient` is the one function that cuts such a row down.
 *
 * Pure, no database: the same rule `canSeeArchivedPatients` states, applied to a row in hand.
 */
import { describe, expect, it } from 'vitest'
import { redactArchivedPatient } from '../../src/lib/patient-visibility'

/** A whole `patients` row, as a money read used to send it. */
const archivedRow = () => ({
  id: 'p-1',
  name: 'Sarah Sackey',
  patientId: '#FDM000123',
  phone: '0244000111',
  email: 'sarah@example.test',
  dob: new Date('1990-05-05T00:00:00Z'),
  gender: 'female',
  address: '12 Palm Street, Accra',
  occupation: 'Teacher',
  isChild: true,
  guardianName: 'Efua Sackey',
  guardianPhone: '0244000222',
  guardianEmail: 'efua@example.test',
  insuranceProvider: 'Acme',
  emergencyContactPhone: '0244000333',
  profileImage: 'private-file://x',
  pwaAccessEnabled: true,
  archived: true,
  archivedAt: new Date('2026-11-01T10:00:00Z'),
  archivedBy: 'admin-1',
  createdAt: new Date('2025-01-01T00:00:00Z'),
})

const activeRow = () => ({ ...archivedRow(), archived: false, archivedAt: null, archivedBy: null })

const NON_ADMINS = [
  ['a receptionist', { roleId: 'receptionist' }],
  ['a doctor', { roleId: 'doctor' }],
  ['a lab technician', { roleId: 'lab_technician' }],
  ['an HR administrator', { roleId: 'hr_admin' }],
  ['a custom role', { roleId: 'practice_manager' }],
  ['a person with no role', { roleId: null }],
  ['a user object with no roleId', {}],
  ['nobody', null],
  ['an undefined viewer', undefined],
] as const

describe('redactArchivedPatient: what a non-administrator may know about an archived patient', () => {
  it.each(
    NON_ADMINS
  )('for %s an archived patient is its id, its name and its printed code, and nothing else', (_who, viewer) => {
    const shown = redactArchivedPatient(archivedRow(), viewer)

    expect(shown).toEqual({ id: 'p-1', name: 'Sarah Sackey', patientId: '#FDM000123' })
    // Not "undefined" keys that happen to serialise away: the keys themselves are not there.
    expect(Object.keys(shown as object).sort()).toEqual(['id', 'name', 'patientId'])
  })

  it('drops the contact details, the guardian, the date of birth and the archived flags', () => {
    const shown = redactArchivedPatient(archivedRow(), { roleId: 'receptionist' }) as Record<
      string,
      unknown
    >

    for (const key of [
      'phone',
      'email',
      'dob',
      'gender',
      'address',
      'occupation',
      'isChild',
      'guardianName',
      'guardianPhone',
      'guardianEmail',
      'insuranceProvider',
      'emergencyContactPhone',
      'profileImage',
      'pwaAccessEnabled',
      'archived',
      'archivedAt',
      'archivedBy',
      'createdAt',
    ])
      expect(shown, key).not.toHaveProperty(key)
  })

  it('does not tell a non-administrator that the patient is archived, whichever key the row carries it under', () => {
    const shown = JSON.stringify(redactArchivedPatient(archivedRow(), { roleId: 'receptionist' }))

    expect(shown).not.toMatch(/archiv/i)
  })

  it('shows the Administrator the row exactly as it is (the same object)', () => {
    const row = archivedRow()

    expect(redactArchivedPatient(row, { roleId: 'admin' })).toBe(row)
    expect(row.phone).toBe('0244000111')
  })

  it('a role that is merely called admin is not the Administrator (the `role` column makes nobody one)', () => {
    const shown = redactArchivedPatient(archivedRow(), {
      roleId: 'receptionist',
      role: 'admin',
    } as {
      roleId: string
    })

    expect(Object.keys(shown as object).sort()).toEqual(['id', 'name', 'patientId'])
  })

  it.each(
    NON_ADMINS
  )('an ACTIVE patient is left untouched for %s (the same object, every column)', (_who, viewer) => {
    const row = activeRow()

    expect(redactArchivedPatient(row, viewer)).toBe(row)
  })

  it('a patient whose archived flag is missing (a read that never asked for it) is left untouched', () => {
    const row = { id: 'p-2', name: 'Kofi', phone: '0244000999' }

    expect(redactArchivedPatient(row, { roleId: 'receptionist' })).toBe(row)
  })

  it('a missing row comes back as it is: null stays null, undefined stays undefined', () => {
    expect(redactArchivedPatient(null, { roleId: 'receptionist' })).toBeNull()
    expect(redactArchivedPatient(undefined, { roleId: 'receptionist' })).toBeUndefined()
    expect(redactArchivedPatient(null, { roleId: 'admin' })).toBeNull()
  })

  it('a read that did not select the code yields the keys it has, never an undefined one', () => {
    const shown = redactArchivedPatient(
      { id: 'p-3', name: 'Yaw', phone: '0244000888', archived: true },
      { roleId: 'doctor' }
    )

    expect(shown).toEqual({ id: 'p-3', name: 'Yaw' })
    expect(Object.keys(shown as object)).toEqual(['id', 'name'])
  })

  it('redacting twice changes nothing more (a redacted row has no archived flag to act on)', () => {
    const once = redactArchivedPatient(archivedRow(), { roleId: 'receptionist' })

    expect(redactArchivedPatient(once, { roleId: 'receptionist' })).toBe(once)
  })

  it('does not change the row it is given (a caller may still hold it)', () => {
    const row = archivedRow()

    redactArchivedPatient(row, { roleId: 'receptionist' })

    expect(row.phone).toBe('0244000111')
    expect(row.archived).toBe(true)
  })

  it('the rule is the module’s own: only an Administrator keeps the row (one definition of who that is)', async () => {
    const { canSeeArchivedPatients } = await import('../../src/lib/patient-visibility')
    const row = archivedRow()

    for (const [, viewer] of NON_ADMINS) {
      expect(canSeeArchivedPatients(viewer)).toBe(false)
      expect(redactArchivedPatient(row, viewer)).not.toBe(row)
    }
    expect(canSeeArchivedPatients({ roleId: 'admin' })).toBe(true)
    expect(redactArchivedPatient(row, { roleId: 'admin' })).toBe(row)
  })
})
