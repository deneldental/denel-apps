/**
 * My profile's "Where you're signed in" (Task 4.7): the list, Try again, and "Sign out my other
 * devices", for the shared `SignedInDevices` block. The portal and the HR app keep this file
 * identical (portals/tests/unit/profile-signed-in-devices-source.test.ts).
 *
 * It says nothing aloud itself: the block's polite line announces the outcome once (UX-33: a toast
 * that said the same sentence made it two).
 */
import type { OwnSessionList, SignOutOthersOutcome } from '@denel/utils'
import { useCallback, useEffect, useRef, useState } from 'react'
import { getOwnSessions, signOutOtherDevices } from './own-sessions'

export function useOwnSessions() {
  const [devices, setDevices] = useState<OwnSessionList | null>(null)
  const [failed, setFailed] = useState(false)
  // Only the latest read may set the list: an older answer arriving late is dropped.
  const latest = useRef(0)

  /** Reads the list. A quiet read keeps what is shown while it runs, and if it fails. */
  const load = useCallback(async (quiet = false) => {
    const call = ++latest.current
    if (!quiet) {
      setDevices(null)
      setFailed(false)
    }
    const list = await getOwnSessions()
    if (call !== latest.current) return
    if (list) {
      setDevices(list)
      setFailed(false)
    } else if (!quiet) {
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const retry = useCallback(() => {
    void load()
  }, [load])

  const signOutOthers = useCallback(async (): Promise<SignOutOthersOutcome> => {
    const outcome = await signOutOtherDevices()
    if (outcome.ok) {
      // Only this device is left: shown at once (no older read may undo it), then read afresh.
      latest.current++
      setDevices((list) => list && { ...list, sessions: list.sessions.filter((s) => s.isCurrent) })
    }
    // After a failure too: the list shows what is really there now.
    void load(true)
    return outcome
  }, [load])

  return { devices, failed, retry, signOutOthers }
}
