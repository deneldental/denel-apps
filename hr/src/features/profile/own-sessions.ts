/**
 * My profile's two calls for "Where you're signed in" (Task 4.7). Neither carries an id or a body:
 * the server answers only with the caller's own sessions, and signs out every one of them but the
 * one this page is using. The portal and the HR app keep this file identical
 * (portals/tests/unit/profile-signed-in-devices-source.test.ts).
 */
import {
  type OwnSessionList,
  readOwnSessions,
  readSignOutOthers,
  type SignOutOthersOutcome,
} from '@denel/utils'
import { api } from '@/lib/api-client'

/** Where you are signed in; null when the list could not be loaded. */
export async function getOwnSessions(): Promise<OwnSessionList | null> {
  try {
    return readOwnSessions(await api.get('/api/profile/sessions'))
  } catch {
    return null
  }
}

/** Sign out every other device of yours. Never throws: a failure is an outcome. */
export async function signOutOtherDevices(): Promise<SignOutOthersOutcome> {
  try {
    return readSignOutOthers(await api.delete('/api/profile/sessions/others'))
  } catch {
    return { ok: false, code: null }
  }
}
