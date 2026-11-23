/**
 * The portal's "Hours Before" box and the server agree on the most hours a reminder stage may be set
 * to (batch B2, phase 2, 3-20).
 *
 * The stage save refuses hours above 720 (30 days) with a sentence (lib/reminder-stages.ts, audit
 * item 3-20); the portal's box used to accept any whole number, so a clinic could type 1000, press
 * Save Stage and read "A reminder cannot be sent more than 720 hours" from the server. The box now
 * refuses it first, with its own sentence. The two numbers live in two packages that cannot import
 * each other, so this test reads the portal's file and fails when they differ.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAX_STAGE_HOURS, STAGE_REFUSALS } from '../../src/lib/reminder-stages'
import { BACKEND_SRC } from './_source-scan'

const PORTAL_FILE = resolve(
  BACKEND_SRC,
  '../../portals/src/features/settings/lib/reminder-stage.ts'
)

describe('the portal and the server agree on the hours of a reminder stage', () => {
  const portal = readFileSync(PORTAL_FILE, 'utf8')

  it('the portal exports the same most as the server, as a plain number', () => {
    const match = /export const MAX_STAGE_HOURS = (\d+)\b/.exec(portal)

    expect(match, 'reminder-stage.ts exports MAX_STAGE_HOURS = <number>').not.toBeNull()
    expect(Number(match?.[1])).toBe(MAX_STAGE_HOURS)
  })

  it('the portal builds its sentence from that number, so the box and the limit cannot drift apart', () => {
    expect(portal).toMatch(/\(1 to \$\{MAX_STAGE_HOURS\}\)/)
    expect(portal).toMatch(/hours <= MAX_STAGE_HOURS/)
  })

  it('the server’s own sentence for too many hours names the same number', () => {
    expect(STAGE_REFUSALS.hoursTooMany).toContain(String(MAX_STAGE_HOURS))
  })
})
