/**
 * The recovery administrator (audit 2, L2-13).
 *
 * `seed-admin.ts` re-syncs the seeded administrator's password from `SEED_ADMIN_PASSWORD` on every
 * production deploy: the account is the recovery login (P1-03, a forced change of its first
 * password, was left out for that reason), so a password someone sets for it in My profile is
 * silently undone by the next deploy, and they find "Invalid email or password". The permissions
 * payload therefore says whether the signed-in person IS that account (`recoveryAccount`) so both My
 * profile pages can say so beside the password form. Which account it is comes from the same
 * setting the seed reads, `SEED_ADMIN_EMAIL` (default `admin@deneldental.com`), compared the way
 * logins are stored: trimmed and lower-cased. The address itself is never sent.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const envState = vi.hoisted(() => ({ SEED_ADMIN_EMAIL: undefined as string | undefined }))
vi.mock('../../src/config/env', () => ({
  env: {
    get SEED_ADMIN_EMAIL() {
      return envState.SEED_ADMIN_EMAIL
    },
  },
}))

import { DEFAULT_SEED_ADMIN_EMAIL, isRecoveryAccount } from '../../src/lib/recovery-account'

describe('isRecoveryAccount', () => {
  it('is the seeded administrator’s address, whatever its capitals or spaces', () => {
    envState.SEED_ADMIN_EMAIL = 'Owner@Clinic.Test'
    expect(isRecoveryAccount('owner@clinic.test')).toBe(true)
    expect(isRecoveryAccount('  OWNER@clinic.test ')).toBe(true)
  })

  it('is nobody else: not another administrator, not an address that only contains it', () => {
    envState.SEED_ADMIN_EMAIL = 'owner@clinic.test'
    expect(isRecoveryAccount('other@clinic.test')).toBe(false)
    expect(isRecoveryAccount('xowner@clinic.test')).toBe(false)
    expect(isRecoveryAccount('owner@clinic.test.evil.example')).toBe(false)
    expect(isRecoveryAccount('')).toBe(false)
    expect(isRecoveryAccount(null)).toBe(false)
    expect(isRecoveryAccount(undefined)).toBe(false)
  })

  it('uses the seed’s own default when the setting is not set (or is empty)', () => {
    for (const unset of [undefined, '']) {
      envState.SEED_ADMIN_EMAIL = unset
      expect(isRecoveryAccount(DEFAULT_SEED_ADMIN_EMAIL)).toBe(true)
      expect(isRecoveryAccount('someone.else@clinic.test')).toBe(false)
    }
  })

  it('that default is the one seed-admin.ts falls back to', () => {
    const seed = readFileSync(resolve(__dirname, '../../src/scripts/seed-admin.ts'), 'utf8')
    expect(seed).toContain(`process.env.SEED_ADMIN_EMAIL || '${DEFAULT_SEED_ADMIN_EMAIL}'`)
  })
})
