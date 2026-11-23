/**
 * The wide logo for DARK backgrounds is a new field of the branding config (walk problem P1-07).
 * The config is one `jsonb` value, so no migration was needed — but every config saved BEFORE the
 * field existed has to read as "no dark logo" (null, and the built-in gold logo shows), never as a
 * missing key that a screen could trip over.
 *
 * `getBranding` runs for real against a faked clinic_settings read.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  stored: null as Record<string, unknown> | null,
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () =>
            state.stored ? [{ key: 'integration_branding', value: state.stored }] : [],
        }),
      }),
    }),
  })),
}))

import { getBranding } from '../../src/lib/branding'

afterEach(() => {
  state.stored = null
})

describe('the dark-background wide logo', () => {
  it('a stored config written before this field reads as null', async () => {
    state.stored = {
      name: 'Denel Dental Clinic',
      shortName: 'Denel',
      logoHorizontalUrl: 'https://cdn.test/wide-light.png',
      smsSenderId: 'Denel',
    }

    const branding = await getBranding()

    expect(branding.logoHorizontalDarkUrl).toBeNull()
    // The rest of what was stored is untouched.
    expect(branding.logoHorizontalUrl).toBe('https://cdn.test/wide-light.png')
  })

  it('with nothing stored at all it is null too', async () => {
    state.stored = null

    expect((await getBranding()).logoHorizontalDarkUrl).toBeNull()
  })

  it('a stored dark logo reads back', async () => {
    state.stored = { logoHorizontalDarkUrl: 'https://cdn.test/wide-dark.png' }

    expect((await getBranding()).logoHorizontalDarkUrl).toBe('https://cdn.test/wide-dark.png')
  })
})
