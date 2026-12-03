import { format } from 'date-fns'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { hasAlerted, markRaised, markReviewed } from '@/features/appointments/alerted-appointments'
import { getAppointmentAlertConfig } from '@/lib/actions/settings'
import { api } from '@/lib/api-client'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { useIsReceptionist } from '@/shared/hooks/use-is-receptionist'
import { isSameStoredFile } from '@/shared/lib/file-name'
import { useAppointmentTypeLabel } from '@/shared/utils/appointment-type-label'
import { withDoctorTitle } from '@/shared/utils/doctor-title'

type AlertAppointment = {
  id: string
  date: string
  type: string
  patientName: string
  patientId: string
  doctorName: string | null
}

const POLL_MS = 60_000
const CONFIG_REFRESH_MS = 5 * 60_000

// The `${id}@${isoDate}` keys: what this page has toasted is kept in memory (a visit is raised once per page), and
// what the person REVIEWED is kept for the life of the browser tab (`alerted-appointments.ts`): a reload does not
// ring a reviewed alert again, and brings back one nobody pressed Reviewed on. Including the date means a
// reschedule of the same appointment row produces a fresh alert when its new time approaches.

export function AppointmentAlertMonitor() {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const pendingCountRef = useRef(0)
  // The bell is for the front desk, which prepares for arrivals: the receptionist role and nobody else
  // (Task 8.18, P2-130). Everything below is asked, polled and shown only for her, and nothing is asked
  // while her permissions are still being read. The route stays open to every `appointments:read` holder:
  // the bell is a notification audience, not an access boundary.
  const { isReceptionist } = useIsReceptionist()

  const ensureAudio = useCallback((url: string | null): HTMLAudioElement | null => {
    if (!url) return null
    const current = audioRef.current
    if (!current || current.src !== url) {
      // The sound's link is re-signed every 15 minutes. While it is ringing,
      // keep the ringing element — replacing it would leave it looping with
      // nothing able to stop it. Otherwise swap in the fresh link, silencing
      // the old element first.
      if (current && !current.paused && isSameStoredFile(current.src, url)) return current
      current?.pause()
      const el = new Audio(url)
      el.loop = true
      audioRef.current = el
    }
    return audioRef.current
  }, [])

  const stopRinging = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.currentTime = 0
    }
  }, [])

  // Shares its cache entry with settings/components/alerts-section.tsx, so
  // saving a new duration/sound there refetches this immediately instead of
  // waiting up to CONFIG_REFRESH_MS for the next poll.
  const configQuery = useApiQuery(
    queryKeys.settings.appointmentAlertConfig(),
    () => getAppointmentAlertConfig(),
    { refetchInterval: CONFIG_REFRESH_MS, enabled: isReceptionist }
  )
  const minutes = configQuery.data?.durationMinutes ?? 30
  const soundDataUrl = configQuery.data?.soundDataUrl ?? null

  // Give the initial config fetch a moment before the first alert check, same
  // as the original 5s delayed first poll.
  const [alertsEnabled, setAlertsEnabled] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setAlertsEnabled(true), 5_000)
    return () => clearTimeout(t)
  }, [])

  const alertsQuery = useApiQuery(
    ['appointments', 'upcoming-alerts', minutes] as const,
    () => api.get<AlertAppointment[]>(`/api/appointments/upcoming-alerts?minutes=${minutes}`),
    { enabled: alertsEnabled && isReceptionist, refetchInterval: POLL_MS }
  )
  // The visit's type as the clinic wrote it ("Check-up"), not the stored name (P2-07). Read when the
  // alerts are, so it is there before the first toast.
  const typeLabel = useAppointmentTypeLabel({ enabled: alertsEnabled && isReceptionist })

  useEffect(() => {
    // Anyone but the receptionist hears nothing, whatever an earlier read left in the cache.
    if (!isReceptionist) return
    const list = alertsQuery.data
    if (!list) return

    for (const appt of list) {
      const key = `${appt.id}@${new Date(appt.date).toISOString()}`
      if (hasAlerted(key)) continue
      markRaised(key)

      const time = format(new Date(appt.date), 'h:mm a')
      const doctor = appt.doctorName ? withDoctorTitle(appt.doctorName) : 'doctor'

      pendingCountRef.current += 1
      const audio = ensureAudio(soundDataUrl)
      if (audio) {
        audio.currentTime = 0
        audio.play().catch(() => {})
      }

      let acknowledged = false
      const ack = () => {
        if (acknowledged) return
        acknowledged = true
        // Only now is the alert remembered for the tab: a reload while the toast was still on screen, with
        // Reviewed not pressed, must bring it back (P2-201, review I-2).
        markReviewed(key)
        pendingCountRef.current = Math.max(0, pendingCountRef.current - 1)
        if (pendingCountRef.current === 0) stopRinging()
      }

      toast.warning(`Appointment in ~${minutes} min — ${appt.patientName}`, {
        description: `${time} with ${doctor} · ${typeLabel(appt.type)}`,
        duration: Number.POSITIVE_INFINITY,
        dismissible: false,
        action: {
          label: 'Reviewed',
          onClick: ack,
        },
        onDismiss: ack,
      })
    }
  }, [alertsQuery.data, ensureAudio, soundDataUrl, stopRinging, minutes, typeLabel, isReceptionist])

  useEffect(() => stopRinging, [stopRinging])

  return null
}
