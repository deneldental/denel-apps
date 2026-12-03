import { format } from 'date-fns'
import {
  AlertTriangle,
  Armchair,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileText,
  Flag,
  Loader2,
  Pencil,
  Send,
  Stethoscope,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { appointmentAccess } from '@/features/appointments/appointment-access'
import {
  canRecordConfirmation,
  isPastVisitReason,
  PAST_VISIT_REASON_MESSAGE,
} from '@/features/appointments/appointment-actions'
import {
  RescheduleAppointmentDialog,
  SendReminderDialog,
} from '@/features/appointments/components/appointment-action-dialogs'
import { CancelAppointmentDialog } from '@/features/appointments/components/cancel-appointment-dialog'
import { CheckInFlow } from '@/features/appointments/components/check-in-flow'
import { blocksDoctorTime } from '@/features/appointments/conflicts'
import { updateAppointment } from '@/lib/actions/appointments'
import { getDoctorUnavailability } from '@/lib/actions/doctor-availability'
import { getDoctors } from '@/lib/actions/doctors'
import { getAppointmentSyncStatus, resyncAppointmentToGoogle } from '@/lib/actions/google-calendar'
import { api } from '@/lib/api-client'
import { PatientPicker } from '@/shared/components/patient-picker'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import { Checkbox } from '@/shared/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/components/ui/dialog'
import { Input } from '@/shared/components/ui/input'
import { Label } from '@/shared/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select'
import { Textarea } from '@/shared/components/ui/textarea'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/shared/components/ui/tooltip'
import { useLookup } from '@/shared/hooks/use-lookup'
import { useSubmitGuard } from '@/shared/hooks/use-submit-guard'
import { useAppointmentTypeLabel } from '@/shared/utils/appointment-type-label'

export interface Appointment {
  id: string
  patientId: string
  doctorId: string
  date: Date | string
  durationMinutes: number
  status: string
  type: string
  notes?: string | null
  patient?: {
    name: string
    phone?: string | null
    /** A child's reminder goes to the guardian: the dialog names and gates on that number (Task 8.9). */
    isChild?: boolean | null
    guardianName?: string | null
    guardianPhone?: string | null
  }
  doctor?: {
    specialty?: string | null
    user?: {
      name: string
    }
  }
  [key: string]: unknown
}

interface AppointmentDetailDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  appointment: Appointment | null
  onUpdate?: () => void
  onDelete?: () => void
  readOnly?: boolean
  /** Admins can override the past-appointment lock with a reason. */
  isAdmin?: boolean
}

/**
 * The fields of a saved visit that the read view shows and that the save's answer carries whole. The
 * patient and the doctor are left out on purpose: the screen names them from relations the answer does not
 * hold, so laying a new id over the old name would show a mismatch until the list comes back.
 */
const SAVED_FIELDS = ['date', 'status', 'type', 'notes', 'durationMinutes'] as const

export function AppointmentDetailDialog({
  open,
  onOpenChange,
  appointment: appointmentProp,
  onUpdate,
  onDelete,
  readOnly = false,
  isAdmin = false,
}: AppointmentDetailDialogProps) {
  const _navigate = useNavigate()
  // What the last save or cancel answered, laid over the visit the dialog was given, for as long as the
  // parent has not handed over a newer copy of it (a new object, from the reloaded list). The parent's
  // copy is the row as the list held it a moment ago, so without this the read view kept the old status
  // and time after "Save Changes" (P2-152).
  const [saved, setSaved] = useState<{ base: Appointment; fields: Record<string, unknown> } | null>(
    null
  )
  const appointment = useMemo(
    () =>
      appointmentProp && saved?.base === appointmentProp
        ? { ...appointmentProp, ...saved.fields }
        : appointmentProp,
    [appointmentProp, saved]
  )
  // The visit the dialog was handed in its LATEST render. `showSaved` runs after the server has answered, so
  // it must not take the visit of the render that built it: a reload may have handed over a newer copy while
  // the answer was on its way, and the saved fields belong over the copy that is on screen when it arrives
  // (review m1).
  const latestAppointment = useRef(appointmentProp)
  latestAppointment.current = appointmentProp
  const [isEditMode, setIsEditMode] = useState(false)
  // The red cross and the calendar-clock icon open the card menu's own dialogs (P2-202, P2-203): the question
  // before a cancel, and "Reschedule appointment". The reschedule dialog is handed the visit as it was when
  // the icon was pressed, not the live copy: it fills its boxes from the visit it is given, and a reload of
  // the list hands this dialog a new object for the same visit, which would wipe what was typed.
  const [showCancelDialog, setShowCancelDialog] = useState(false)
  const [rescheduleTarget, setRescheduleTarget] = useState<Appointment | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [showSendReminderConfirm, setShowSendReminderConfirm] = useState(false)
  const [showNoShowDialog, setShowNoShowDialog] = useState(false)
  const [noShowNote, setNoShowNote] = useState('')
  // "Mark completed" asks first (P2-24): a completed visit moves to Done and cannot be reopened. The
  // guard makes two quick clicks on the answer send ONE request.
  const [showCompleteDialog, setShowCompleteDialog] = useState(false)
  const { isSubmitting: isCompleting, submit: submitComplete } = useSubmitGuard()
  interface Doctor {
    id: string
    user?: {
      name: string
    }
  }
  const [doctorsList, setDoctorsList] = useState<Doctor[]>([])
  // Shared appointment-type lookup — refreshes when Settings edits it, no reload.
  const { rows: appointmentTypesList } = useLookup('appointment-types', {
    enabled: isEditMode && open,
  })
  // The type as the clinic wrote it ("Check-up"), for the title and the read-only Type line (P2-07).
  const typeLabel = useAppointmentTypeLabel({ enabled: open })
  const [checkInOpen, setCheckInOpen] = useState(false)
  /** Reason captured when an admin edits a past appointment. */
  const [overrideReason, setOverrideReason] = useState('')
  /** Google Calendar mirror status for this appointment. */
  const [gcalSync, setGcalSync] = useState<{
    method?: 'oauth' | 'service_account'
    configured: boolean
    doctorConnected: boolean
    eventLinked: boolean
    syncedAt: string | null
  } | null>(null)
  const [gcalResyncing, setGcalResyncing] = useState(false)

  // Form state
  const [formData, setFormData] = useState({
    date: '',
    time: '',
    type: '',
    status: '',
    notes: '',
    patientId: '',
    doctorId: '',
  })
  const [sendSMS, setSendSMS] = useState(false)

  const [blockTimes, setBlockTimes] = useState<any[]>([])

  useEffect(() => {
    if (open && formData.doctorId) {
      getDoctorUnavailability(formData.doctorId).then((res) => {
        if (res.success && res.data) {
          setBlockTimes(res.data)
        }
      })
    }
  }, [open, formData.doctorId])

  const editConflict = useMemo(() => {
    if (!formData.doctorId || !formData.date || !formData.time) return null
    // A visit that holds the doctor's time, by the rule the server and the block time sheet use
    // (`blocksDoctorTime`): every status but an ended one, not three of them (final-fix V-13).
    if (!blocksDoctorTime(formData.status)) return null

    const start = new Date(`${formData.date}T${formData.time}`)
    if (Number.isNaN(start.getTime())) return null
    const end = new Date(start.getTime() + (appointment?.durationMinutes || 30) * 60_000)

    for (const bt of blockTimes) {
      if (bt.doctorId !== formData.doctorId) continue
      const btStart = new Date(bt.startTime).getTime()
      const btEnd = new Date(bt.endTime).getTime()
      if (start.getTime() < btEnd && btStart < end.getTime()) {
        return bt
      }
    }
    return null
  }, [
    formData.doctorId,
    formData.date,
    formData.time,
    formData.status,
    blockTimes,
    appointment?.durationMinutes,
  ])

  const hasBlockConflict = useMemo(() => {
    if (!appointment || blockTimes.length === 0) return false
    const apptStart = new Date(appointment.date).getTime()
    const apptEnd = apptStart + (appointment.durationMinutes || 30) * 60_000
    if (!blocksDoctorTime(appointment.status)) return false

    return blockTimes.some((bt) => {
      const btStart = new Date(bt.startTime).getTime()
      const btEnd = new Date(bt.endTime).getTime()
      return apptStart < btEnd && btStart < apptEnd
    })
  }, [appointment, blockTimes])

  // The form is seeded from the visit when it is opened, and again when the form is left (Save or Cancel), but
  // NOT while the same visit is being edited: the list behind the dialog reloads (a refocused tab, a patient's
  // answer on the reminder link) and hands over a new row for the visit, and seeding again then put back the
  // note a receptionist had typed and the time she had moved (review I1). A different visit is a new form.
  const seededFor = useRef<string | null>(null)
  useEffect(() => {
    if (!appointment) return
    if (isEditMode && seededFor.current === appointment.id) return
    seededFor.current = appointment.id

    const appointmentDate = new Date(appointment.date)
    const dateStr = new Date(
      appointmentDate.getTime() - appointmentDate.getTimezoneOffset() * 60000
    )
      .toISOString()
      .slice(0, 10)
    const timeStr = new Date(
      appointmentDate.getTime() - appointmentDate.getTimezoneOffset() * 60000
    )
      .toISOString()
      .slice(11, 16)

    setFormData({
      date: dateStr,
      time: timeStr,
      type: appointment.type || '',
      status: appointment.status || 'scheduled',
      notes: appointment.notes || '',
      patientId: appointment.patientId || '',
      doctorId: appointment.doctorId || '',
    })
  }, [appointment, isEditMode])

  // Fetch the Google Calendar sync status for the row we're viewing — for an administrator only (P2-07):
  // it is the Google Calendar set-up ("Not configured on server", a re-sync button), not something a
  // front-desk screen has any use for, so nobody else asks the server for it.
  useEffect(() => {
    if (!open || !appointment?.id || !isAdmin) {
      setGcalSync(null)
      return
    }
    let cancelled = false
    getAppointmentSyncStatus(appointment.id).then((r) => {
      if (cancelled) return
      if (r.success && r.data) setGcalSync(r.data)
    })
    return () => {
      cancelled = true
    }
  }, [open, appointment?.id, isAdmin])

  useEffect(() => {
    if (isEditMode && open) {
      getDoctors().then((res) => {
        if (res.success) {
          setDoctorsList(res.data || [])
        } else {
          toast.error(res.error || 'Failed to load doctors')
        }
      })
    }
  }, [isEditMode, open])

  useEffect(() => {
    if (!open) {
      setIsEditMode(false)
      // A question left open when the visit closed must not be waiting for the next visit.
      setShowCompleteDialog(false)
      setShowCancelDialog(false)
      setRescheduleTarget(null)
    }
  }, [open])

  if (!appointment) return null

  const appointmentDate = new Date(appointment.date)
  const endTime = new Date(appointmentDate.getTime() + (appointment.durationMinutes || 30) * 60000)

  // The past-appointment lock (admins can override with a reason), yesterday's close-out for a non-admin
  // (decision D6), the read-only path for a completed visit, and what the visit offers: one rule, shared
  // with reception's Activity list, in `appointmentAccess`.
  const { isPast, lockedForRole, adminCanOverridePast, closeOutOnly, actions } = appointmentAccess(
    { status: appointment.status, date: appointmentDate },
    { isAdmin, readOnly }
  )

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'scheduled':
        return 'default'
      case 'confirmed':
      case 'checked_in':
      case 'in_chair':
        return 'secondary'
      case 'completed':
        return 'secondary'
      case 'cancelled':
      case 'no_show':
      case 'no-show':
        return 'destructive'
      default:
        return 'outline'
    }
  }

  /** Show what the server answered for the visit now, without waiting for the list to reload. */
  function showSaved(answer: unknown) {
    const base = latestAppointment.current
    if (!base || !answer || typeof answer !== 'object') return
    const row = answer as Record<string, unknown>
    const fields: Record<string, unknown> = {}
    for (const key of SAVED_FIELDS) {
      if (key in row) fields[key] = row[key]
    }
    setSaved({ base, fields })
  }

  const handleSave = async () => {
    if (!appointment) return

    setIsLoading(true)

    try {
      // Combine date and time into a single Date object
      const dateTime = new Date(`${formData.date}T${formData.time}`)

      // Check if date/time has changed (rescheduled)
      const originalDate = new Date(appointment.date)
      const originalDateStr = new Date(
        originalDate.getTime() - originalDate.getTimezoneOffset() * 60000
      )
        .toISOString()
        .slice(0, 10)
      const originalTimeStr = new Date(
        originalDate.getTime() - originalDate.getTimezoneOffset() * 60000
      )
        .toISOString()
        .slice(11, 16)

      const isRescheduled = formData.date !== originalDateStr || formData.time !== originalTimeStr

      // A moved `scheduled` visit becomes 'rescheduled' ONLY when the person left Status alone. A status they
      // chose is kept (Confirmed, "the patient confirmed the new time by phone"; Cancelled; Completed): the
      // server stores what it is sent, and a real move clears the old answer and re-arms the reminders on its
      // own. This line used to override the choice without a word (the review of Task 8.22-G, I-1).
      let status = formData.status
      if (isRescheduled && appointment.status === 'scheduled' && formData.status === 'scheduled') {
        status = 'rescheduled'
      }

      const updateData = {
        date: dateTime,
        type: formData.type,
        status: status,
        notes: formData.notes || null,
        patientId: formData.patientId,
        doctorId: formData.doctorId,
      }

      // Past-appointment admin override — the backend rejects past edits
      // without a 3+ char reason. Validate here so the toast is descriptive.
      const isPastNow =
        new Date(appointment.date) <
        (() => {
          const t = new Date()
          t.setHours(0, 0, 0, 0)
          return t
        })()
      if (isPastNow && overrideReason.trim().length < 3) {
        toast.error('Editing a past appointment requires a reason (3+ chars).')
        setIsLoading(false)
        return
      }

      // Check if rescheduling or changing doctor hits a blocked time slot
      const movesTime = formData.date !== originalDateStr || formData.time !== originalTimeStr
      const movesDoctor = formData.doctorId !== appointment.doctorId
      if ((movesTime || movesDoctor) && editConflict) {
        toast.error(
          `Doctor is unavailable during this time (${editConflict.reason || 'Blocked slot'})`
        )
        setIsLoading(false)
        return
      }

      const result = await updateAppointment(
        appointment.id,
        updateData,
        sendSMS,
        isPastNow ? overrideReason.trim() : undefined
      )

      if (result.success) {
        // What happened to the text, whatever was edited: a ticked "Send SMS notification" with no
        // number to text, or a failed send, is said, not "updated successfully" (final review R2-3).
        const done = isRescheduled ? 'Appointment rescheduled' : 'Appointment updated'
        if (result.smsError) {
          toast.warning(`${done}, but SMS failed: ${result.smsError}`)
        } else if (result.smsSent) {
          toast.success(`${done} and SMS notification sent.`)
        } else {
          toast.success(`${done} successfully.`)
        }
        showSaved(result.data)
        setIsEditMode(false)
        onUpdate?.()
      } else {
        toast.error(result.error || 'Failed to update appointment.')
      }
    } catch {
      toast.error('An error occurred while updating the appointment.')
    } finally {
      setIsLoading(false)
    }
  }

  const handleCancel = () => {
    // Reset form data to original appointment values
    if (appointment) {
      const appointmentDate = new Date(appointment.date)
      const dateStr = new Date(
        appointmentDate.getTime() - appointmentDate.getTimezoneOffset() * 60000
      )
        .toISOString()
        .slice(0, 10)
      const timeStr = new Date(
        appointmentDate.getTime() - appointmentDate.getTimezoneOffset() * 60000
      )
        .toISOString()
        .slice(11, 16)

      setFormData({
        date: dateStr,
        time: timeStr,
        type: appointment.type || '',
        status: appointment.status || 'scheduled',
        notes: appointment.notes || '',
        patientId: appointment.patientId || '',
        doctorId: appointment.doctorId || '',
      })
    }
    setIsEditMode(false)
  }

  // The calendar-clock icon opens the same dialog as the card's "Reschedule" (P2-203): New date, New time,
  // "Notify patient by SMS" ticked. The inline form below is Edit's own.
  const handleReschedule = () => setRescheduleTarget(appointment)

  // The red cross asks first, as the card's "Cancel appointment" does (P2-202); the dialog sends the cancel.
  const handleCancelAppointment = () => setShowCancelDialog(true)

  // Check in runs through the shared flow (check-in-flow.tsx): the payment sheet
  // is told this visit, a one-time payment is taken BY the check-in request, and a
  // failure after a plan or insurance payment is shown with a retry that cannot
  // charge again. Which statuses may check in is decided by actionsFor().
  const handleCheckIn = () => setCheckInOpen(true)

  // ── Workflow transitions (Phase 1.5) ────────────────────────────────────────
  async function runTransition(
    action: 'seat' | 'complete' | 'no-show' | 'cancel',
    label: string,
    notes?: string
  ): Promise<boolean> {
    if (!appointment) return false
    const payload: { action: string; notes?: string; overrideReason?: string } = { action }
    if (notes?.trim()) payload.notes = notes.trim()
    // An admin changing a visit from a previous day must say why; the server
    // refuses it otherwise and keeps the reason in the audit trail.
    if (adminCanOverridePast) {
      if (!isPastVisitReason(overrideReason)) {
        toast.error(PAST_VISIT_REASON_MESSAGE)
        return false
      }
      payload.overrideReason = overrideReason.trim()
    }
    setIsLoading(true)
    try {
      const res = await api.patch(`/api/appointment-workflow/${appointment.id}/transition`, payload)
      if (res.success) {
        toast.success(label)
        onUpdate?.()
        onOpenChange(false)
        return true
      }
      toast.error((res.error as string) || 'Failed')
      return false
    } finally {
      setIsLoading(false)
    }
  }

  async function confirmNoShow() {
    // Keep the dialog (and the note) open when it did not go through.
    const ok = await runTransition('no-show', 'Marked as no-show', noShowNote)
    if (!ok) return
    setShowNoShowDialog(false)
    setNoShowNote('')
  }

  async function confirmComplete() {
    // One request however many times the answer is clicked; the question stays open when it did not go
    // through (a missing reason for a past visit, a refusal from the server).
    await submitComplete(async () => {
      const ok = await runTransition('complete', 'Appointment completed')
      if (ok) setShowCompleteDialog(false)
    })
  }

  // Send-reminder is now delegated to <SendReminderDialog> (in
  // `appointment-action-dialogs.tsx`) so the preview + send are shared with
  // the Today-tab sidebar. The icon button just toggles the dialog open.

  async function handleResyncGcal() {
    if (!appointment) return
    setGcalResyncing(true)
    try {
      const res = await resyncAppointmentToGoogle(appointment.id)
      if (res.success) {
        toast.success('Synced to Google Calendar')
        // Refetch the status so the UI flips from pending → synced.
        const updated = await getAppointmentSyncStatus(appointment.id)
        if (updated.success && updated.data) setGcalSync(updated.data)
      } else {
        toast.error((res.error as string) || 'Failed to sync')
      }
    } finally {
      setGcalResyncing(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl max-h-[90vh] overflow-y-auto"
        aria-describedby={undefined}
      >
        <DialogHeader className="space-y-4">
          <DialogTitle>Appointment Details</DialogTitle>

          {isPast && (
            <div className="rounded-md border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900 p-3 text-xs text-amber-900 dark:text-amber-200">
              {closeOutOnly ? (
                <>
                  <strong>This was yesterday&apos;s appointment.</strong> You can still close it
                  out; any other change is the admin&apos;s.
                </>
              ) : lockedForRole ? (
                <>This appointment has passed. Details are read-only.</>
              ) : (
                <>
                  <strong>Past appointment.</strong> Admin edits are logged with the reason you
                  provide.
                </>
              )}
            </div>
          )}

          {hasBlockConflict && !isEditMode && (
            <div className="rounded-md border border-rose-300 bg-rose-50 dark:bg-rose-950/30 dark:border-rose-900 p-3 text-xs text-rose-900 dark:text-rose-200 flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <strong>Schedule Conflict:</strong> This appointment overlaps with a blocked time
                slot on the doctor's calendar. Please reschedule.
              </div>
            </div>
          )}

          {editConflict && isEditMode && (
            <div className="rounded-md border border-rose-300 bg-rose-50 dark:bg-rose-950/30 dark:border-rose-900 p-3 text-xs text-rose-900 dark:text-rose-200 flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <strong>Doctor Blocked:</strong> Doctor is unavailable during this time (
                {editConflict.reason || 'Blocked slot'}). Rescheduling will fail.
              </div>
            </div>
          )}

          {adminCanOverridePast && (
            <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900 p-3 space-y-2">
              <Label
                htmlFor="override-reason"
                className="text-xs font-medium text-amber-900 dark:text-amber-200"
              >
                Reason for changing this past appointment{' '}
                <span className="text-destructive">*</span>
              </Label>
              <Textarea
                id="override-reason"
                rows={2}
                placeholder="e.g. patient called to correct the time; record was wrong"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                className="text-sm"
              />
              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                Required (3+ chars). Stored in the audit log.
              </p>
            </div>
          )}

          {!isEditMode ? (
            <div className="space-y-6">
              {/* Top action bar — Google-Calendar-style icon row.
                  Status-aware: only renders the actions that apply to the
                  current appointment.status. Less-common actions collapse
                  into the "more" menu so the row stays scannable. */}
              {(!lockedForRole || closeOutOnly) && (
                <TooltipProvider delayDuration={120}>
                  <div className="flex items-center justify-end gap-0.5 -mt-1">
                    {!closeOutOnly && (
                      <IconAction
                        icon={<Pencil className="h-4 w-4" />}
                        label="Edit"
                        onClick={() => setIsEditMode(true)}
                        disabled={isLoading}
                      />
                    )}
                    {actions.checkIn && !isPast && (
                      <IconAction
                        icon={<CheckCircle2 className="h-4 w-4" />}
                        label="Check in"
                        tone="success"
                        onClick={handleCheckIn}
                        disabled={isLoading}
                      />
                    )}
                    {actions.sendReminder && (
                      <IconAction
                        icon={<Send className="h-4 w-4" />}
                        label="Send reminder"
                        onClick={() => setShowSendReminderConfirm(true)}
                        disabled={isLoading}
                      />
                    )}
                    {actions.reschedule && (
                      <IconAction
                        icon={<CalendarClock className="h-4 w-4" />}
                        label="Reschedule"
                        onClick={handleReschedule}
                        disabled={isLoading}
                      />
                    )}
                    {actions.seat && (
                      <IconAction
                        icon={<Armchair className="h-4 w-4" />}
                        label="Seat patient"
                        tone="success"
                        onClick={() => runTransition('seat', 'Patient seated')}
                        disabled={isLoading}
                      />
                    )}
                    {actions.complete && (
                      <IconAction
                        icon={<CheckCircle2 className="h-4 w-4" />}
                        label="Mark completed"
                        tone="success"
                        onClick={() => setShowCompleteDialog(true)}
                        disabled={isLoading}
                      />
                    )}
                    {/* Pre-arrival statuses get the full transition set as
                        direct icons — no nested menu, since the receptionist
                        triggers no-show / cancel often enough that hiding
                        them behind a kebab adds a click without value. */}
                    {actions.noShow && (
                      <IconAction
                        icon={<Flag className="h-4 w-4" />}
                        label="Mark no-show"
                        tone="warning"
                        onClick={() => setShowNoShowDialog(true)}
                        disabled={isLoading}
                      />
                    )}
                    {actions.cancel && (
                      <IconAction
                        icon={<X className="h-4 w-4" />}
                        label="Cancel appointment"
                        tone="destructive"
                        onClick={handleCancelAppointment}
                        disabled={isLoading}
                      />
                    )}
                    {/* Delete hidden on past admin overrides — admins should
                        cancel-via-edit (captures the reason in audit). */}
                    {!isPast && onDelete && (
                      <IconAction
                        icon={<Trash2 className="h-4 w-4" />}
                        label="Delete"
                        tone="destructive"
                        onClick={() => onDelete?.()}
                        disabled={isLoading}
                      />
                    )}
                  </div>
                </TooltipProvider>
              )}

              {/* Title Section */}
              <div className="space-y-2">
                <div className="flex items-start gap-3">
                  <div className="space-y-2 flex-1">
                    <Badge variant={getStatusColor(appointment.status)} className="capitalize">
                      {appointment.status.replace('_', ' ')}
                    </Badge>
                    <div className="text-2xl font-semibold">
                      {`${typeLabel(appointment.type)} — ${appointment.patient?.name || 'Unknown Patient'}`}
                    </div>
                  </div>
                </div>
              </div>

              {/* Date and Time — moved above the patient/doctor row so the
                  primary "when" sits next to the title; the duplicate
                  date line under the title has been removed. */}
              <div className="flex items-start gap-3">
                <Clock className="h-5 w-5 text-muted-foreground mt-0.5" />
                <div className="flex-1 space-y-1">
                  <div className="text-xs text-muted-foreground">Date and Time</div>
                  <div className="text-sm">
                    {format(appointmentDate, 'EEEE, MMMM d')} • {format(appointmentDate, 'h:mm a')}{' '}
                    - {format(endTime, 'h:mm a')}
                  </div>
                </div>
              </div>

              {/* Patient + Doctor — two columns so they sit side-by-side on
                  any reasonable dialog width, stacking only on the narrowest
                  viewports. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="flex items-start gap-3">
                  <User className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div className="flex-1 space-y-1 min-w-0">
                    <div className="text-xs text-muted-foreground">Patient</div>
                    <div className="text-sm font-medium truncate">
                      {appointment.patient?.name || 'Unknown Patient'}
                    </div>
                    {appointment.patient?.phone && (
                      <div className="text-xs text-muted-foreground truncate">
                        {appointment.patient.phone}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <Stethoscope className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div className="flex-1 space-y-1 min-w-0">
                    <div className="text-xs text-muted-foreground">Doctor</div>
                    <div className="text-sm font-medium truncate">
                      {appointment.doctor?.user?.name || 'Unknown Doctor'}
                    </div>
                    {appointment.doctor?.specialty && (
                      <div className="text-xs text-muted-foreground truncate">
                        {appointment.doctor.specialty}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Google Calendar sync state — administrators only (P2-07): `gcalSync` is read only for
                  one (the effect above), so nobody else has any to show. */}
              {gcalSync && (
                <div className="flex items-start gap-3">
                  <Calendar className="h-5 w-5 text-muted-foreground mt-0.5" />
                  <div className="flex-1 space-y-1">
                    <div className="text-xs text-muted-foreground">
                      Google Calendar
                      {gcalSync.method && (
                        <span className="ml-2 text-[10px] uppercase tracking-wide text-muted-foreground/70">
                          {gcalSync.method === 'service_account' ? 'Service account' : 'OAuth'}
                        </span>
                      )}
                    </div>
                    {!gcalSync.configured ? (
                      <div className="text-sm text-muted-foreground">Not configured on server</div>
                    ) : gcalSync.eventLinked ? (
                      <div className="text-sm text-emerald-700 dark:text-emerald-400">
                        ✓ Synced
                        {gcalSync.syncedAt && (
                          <span className="ml-1 text-xs text-muted-foreground">
                            ({format(new Date(gcalSync.syncedAt), 'MMM d, h:mm a')})
                          </span>
                        )}
                        {gcalSync.method === 'service_account' && (
                          <p className="text-[11px] text-muted-foreground mt-0.5">
                            Written to the shared clinic calendar. Inviting attendees needs Google
                            Workspace Domain-Wide Delegation — without it the doctor / patient won't
                            get an email invite and must subscribe to the shared calendar to see it.
                          </p>
                        )}
                      </div>
                    ) : gcalSync.method !== 'service_account' && !gcalSync.doctorConnected ? (
                      <div className="text-sm text-muted-foreground">
                        Doctor hasn't connected their Google account
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="text-sm text-amber-700 dark:text-amber-400">
                          Not yet synced — the event may already exist on the calendar without a
                          link record on our end.
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={handleResyncGcal}
                          disabled={gcalResyncing || isLoading}
                        >
                          {gcalResyncing && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                          Re-sync now
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Description */}
              <div className="flex items-start gap-3">
                <FileText className="h-5 w-5 text-muted-foreground mt-0.5" />
                <div className="flex-1 space-y-1">
                  <div className="text-xs text-muted-foreground">Description</div>
                  {/* The notes are lines joined by a break (the booking note, then a line the check-in adds):
                      keep each on its own line instead of running them together (G-1, P2-237). */}
                  <div className="text-sm whitespace-pre-line">
                    {appointment.notes || 'No description provided.'}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Date and Time */}
              <div className="flex items-start gap-3 py-2">
                <Calendar className="h-5 w-5 text-muted-foreground mt-0.5" />
                <div className="flex-1">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="grid gap-2">
                      <Label htmlFor="date" className="text-xs">
                        Date
                      </Label>
                      <Input
                        id="date"
                        type="date"
                        // Reschedule must move forward — past-appointment lock
                        // protects the existing row, this prevents rescheduling
                        // INTO the past.
                        min={new Date().toISOString().slice(0, 10)}
                        value={formData.date}
                        onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                        required
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="time" className="text-xs">
                        Time
                      </Label>
                      <Input
                        id="time"
                        type="time"
                        value={formData.time}
                        onChange={(e) => setFormData({ ...formData, time: e.target.value })}
                        required
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Patient */}
              <div className="flex items-start gap-3 py-2">
                <Users className="h-5 w-5 text-muted-foreground mt-0.5" />
                <div className="flex-1">
                  <Label className="text-xs text-muted-foreground mb-1 block">Patient</Label>
                  <PatientPicker
                    value={formData.patientId}
                    onChange={(id) => setFormData({ ...formData, patientId: id })}
                    placeholder="Select patient"
                  />
                </div>
              </div>

              {/* Doctor */}
              <div className="flex items-start gap-3 py-2">
                <Stethoscope className="h-5 w-5 text-muted-foreground mt-0.5" />
                <div className="flex-1">
                  <Label className="text-xs text-muted-foreground mb-1 block">Doctor</Label>
                  <Select
                    value={formData.doctorId}
                    onValueChange={(value) => setFormData({ ...formData, doctorId: value })}
                    required
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select doctor" />
                    </SelectTrigger>
                    <SelectContent>
                      {doctorsList.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.user?.name || 'Unknown Doctor'}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Appointment Type */}
              <div className="flex items-start gap-3 py-2">
                <Clock className="h-5 w-5 text-muted-foreground mt-0.5" />
                <div className="flex-1">
                  <Label className="text-xs text-muted-foreground mb-1 block">Type</Label>
                  <Select
                    value={formData.type}
                    onValueChange={(value) => setFormData({ ...formData, type: value })}
                    required
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select type" />
                    </SelectTrigger>
                    <SelectContent>
                      {appointmentTypesList.map((type) => (
                        <SelectItem key={type.id} value={type.name}>
                          {type.displayName || type.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Status */}
              <div className="flex items-start gap-3 py-2">
                <Clock className="h-5 w-5 text-muted-foreground mt-0.5" />
                <div className="flex-1">
                  <Label className="text-xs text-muted-foreground mb-1 block">Status</Label>
                  <Select
                    value={formData.status}
                    onValueChange={(value) => setFormData({ ...formData, status: value })}
                    required
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select status" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="scheduled">Scheduled</SelectItem>
                      {/* A patient who confirms by phone is recorded here. Only a visit the patient has
                          not reached yet can be confirmed: the server refuses it from every other status
                          (G-5, P2-241). */}
                      {canRecordConfirmation(appointment.status) && (
                        <SelectItem value="confirmed">Confirmed</SelectItem>
                      )}
                      <SelectItem value="completed">Completed</SelectItem>
                      <SelectItem value="cancelled">Cancelled</SelectItem>
                      <SelectItem value="rescheduled">Rescheduled</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Notes */}
              <div className="flex items-start gap-3 py-2">
                <FileText className="h-5 w-5 text-muted-foreground mt-0.5" />
                <div className="flex-1">
                  <Label className="text-xs text-muted-foreground mb-1 block">Notes</Label>
                  {/* A multi-line box: a one-line input drops the break between two notes from its value,
                      so a visit that already held two lines saved them glued together (G-1, P2-237). */}
                  <Textarea
                    rows={3}
                    value={formData.notes}
                    onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                    placeholder="Add notes..."
                  />
                </div>
              </div>

              <div className="flex items-center space-x-2 py-2">
                <Checkbox
                  id="send-sms-edit"
                  checked={sendSMS}
                  onCheckedChange={(checked: boolean | 'indeterminate') =>
                    setSendSMS(checked === true)
                  }
                />
                <Label htmlFor="send-sms-edit" className="cursor-pointer text-sm">
                  Send SMS notification
                </Label>
              </div>
            </>
          )}
        </DialogHeader>

        {/* Footer Actions — edit mode only. View mode actions live in the
            icon row at the top of the body (Google-Calendar-style header). */}
        {!lockedForRole && isEditMode && (
          <div className="flex items-center justify-end gap-2 pt-4 mt-4">
            <Button variant="outline" onClick={handleCancel} disabled={isLoading}>
              Cancel
            </Button>
            <Button onClick={handleSave} disabled={isLoading}>
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save Changes
            </Button>
          </div>
        )}
      </DialogContent>

      {/* Check in — payment (one-time / plan / insurance) or no payment, then the
          check-in itself. See check-in-flow.tsx. */}
      <CheckInFlow
        appointment={checkInOpen ? appointment : null}
        onFinished={(outcome) => {
          setCheckInOpen(false)
          if (outcome !== 'cancelled') {
            onUpdate?.()
            onOpenChange(false)
          }
        }}
      />

      {/* Send Reminder — shared SMS-template-preview dialog used by both the
          Today-tab sidebar and this detail dialog so the receptionist sees
          the exact same preview in both surfaces. */}
      <SendReminderDialog
        open={showSendReminderConfirm}
        onOpenChange={setShowSendReminderConfirm}
        appointment={appointment}
        onSent={() => onUpdate?.()}
      />

      {/* Reschedule and Cancel — the card menu's own dialogs (one component each), so the same action asks
          the same question and texts the same people wherever it is pressed (P2-202, P2-203). An
          administrator on a past visit gives the reason in the box above, which both send. Each shows what
          the server answered at once, as Save Changes does. */}
      <RescheduleAppointmentDialog
        open={rescheduleTarget !== null}
        onOpenChange={(next) => {
          if (!next) setRescheduleTarget(null)
        }}
        appointment={rescheduleTarget}
        overrideReason={adminCanOverridePast ? overrideReason : undefined}
        onRescheduled={(answer) => {
          showSaved(answer)
          onUpdate?.()
        }}
      />
      <CancelAppointmentDialog
        open={showCancelDialog}
        onOpenChange={setShowCancelDialog}
        appointment={appointment}
        overrideReason={adminCanOverridePast ? overrideReason : undefined}
        onCancelled={(answer) => {
          showSaved(answer)
          onUpdate?.()
        }}
      />

      {/* No-show Capture Dialog */}
      <Dialog
        open={showNoShowDialog}
        onOpenChange={(next) => {
          setShowNoShowDialog(next)
          if (!next) setNoShowNote('')
        }}
      >
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Mark as no-show</DialogTitle>
            <DialogDescription className="mt-1">
              Record the last response from the patient (optional). This note will be appended to
              the appointment's notes.
            </DialogDescription>
          </DialogHeader>
          <div className="py-2 space-y-2">
            <Label htmlFor="no-show-note" className="text-xs">
              Last response from patient
            </Label>
            <Textarea
              id="no-show-note"
              value={noShowNote}
              onChange={(e) => setNoShowNote(e.target.value)}
              placeholder="e.g. Patient said they were stuck in traffic and would call back..."
              rows={4}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setShowNoShowDialog(false)
                setNoShowNote('')
              }}
              disabled={isLoading}
            >
              Cancel
            </Button>
            <Button onClick={confirmNoShow} disabled={isLoading}>
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mark completed asks first (P2-24): the visit moves to Done and cannot be reopened (the server
          refuses it — reopening could disturb commission and stock), so there is no undo to offer. */}
      <Dialog open={showCompleteDialog} onOpenChange={setShowCompleteDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Mark this visit as completed?</DialogTitle>
            <DialogDescription className="mt-1">
              It moves to Done and cannot be reopened.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowCompleteDialog(false)}
              disabled={isLoading}
            >
              Keep open
            </Button>
            <Button onClick={confirmComplete} disabled={isLoading || isCompleting}>
              {(isLoading || isCompleting) && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Mark completed
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Dialog>
  )
}

// One-off icon action used inside the dialog's top action bar. Wraps a
// ghost icon button with a tooltip and a colour tone so the row stays
// visually consistent across the success / destructive / neutral actions.
function IconAction({
  icon,
  label,
  onClick,
  disabled,
  tone = 'neutral',
}: {
  icon: React.ReactNode
  label: string
  onClick: () => void
  disabled?: boolean
  tone?: 'neutral' | 'success' | 'warning' | 'destructive'
}) {
  const toneClass =
    tone === 'success'
      ? 'text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/30'
      : tone === 'warning'
        ? 'text-amber-600 hover:text-amber-700 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950/30'
        : tone === 'destructive'
          ? 'text-destructive hover:text-destructive hover:bg-destructive/10'
          : ''
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={`h-8 w-8 ${toneClass}`}
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
