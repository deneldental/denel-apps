import { clearAlertedAppointments } from '@/features/appointments/alerted-appointments'
import { forgetSignedIn } from '@/features/auth/signed-in-hint'
import { lockKiosk } from '@/lib/actions/kiosk'

/**
 * Lock the station from a portal screen: end the kiosk session on the server, forget this tab's kiosk keys and
 * the bell alerts the last operator reviewed, and go to the kiosk page for the next operator. It is the ONE
 * place the two "Lock Station" buttons call, the dashboard header's (always visible in kiosk mode) and the name
 * menu's "Lock Station / Switch Doctor": they were the same handler written twice, and only one copy forgot the
 * alerts, so the next operator inherited them (P2-201, re-review I-A). The kiosk page's own unlock clears them
 * too, for the doors that do not pass through here (the browser's back button, an idle lock, a reload).
 */
export async function lockStation(): Promise<void> {
  try {
    await lockKiosk()
  } catch {
    // The station is handed over in this browser whatever the server answers.
  }
  sessionStorage.removeItem('kiosk_mode')
  sessionStorage.removeItem('kiosk_operator')
  // The operator's portal session ended with the lock: nobody is signed in on this browser now.
  forgetSignedIn()
  // The next operator is another person who reaches the portal without passing the sign-in page.
  clearAlertedAppointments()
  window.location.href = '/kiosk'
}
