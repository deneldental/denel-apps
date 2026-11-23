import { bracedList } from '@denel/utils'
import { format } from 'date-fns'
import { Loader2, Send } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { DetailChips } from '@/features/messaging/components/detail-chips'
import { SenderNameField } from '@/features/messaging/components/sender-name-field'
import {
  FOLLOWUP_DETAILS,
  fillTabDetails,
  unfillableForTab,
} from '@/features/messaging/lib/message-details'
import { sendConfirmation } from '@/features/messaging/lib/send-confirmation'
import { senderForSend } from '@/features/messaging/lib/sender'
import { getFollowupAppointments, sendSMS } from '@/lib/actions/sms'
import { useApiMutation, useApiQuery } from '@/lib/query'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/components/ui/card'
import { Label } from '@/shared/components/ui/label'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/components/ui/table'
import { Textarea } from '@/shared/components/ui/textarea'
import { useClinicSmsName } from '@/shared/hooks/use-clinic-sms-name'
import { useConfirm } from '@/shared/hooks/use-confirm'
import { itOrThem, seenAsTyped } from '@/shared/utils/sms-details-copy'

interface FollowupAppointment {
  appointmentId: string
  patientId: string
  patientName: string
  phone: string | null
  appointmentDate: Date
  /** The stored type: its name, a slug (`check_up`). Never shown — `typeLabel` is. */
  appointmentType: string
  /** What the text and the table call the type: its display name ("Check-up"). */
  typeLabel?: string
}

const FOLLOWUP_APPOINTMENTS_KEY = ['messaging', 'sms', 'followup-appointments'] as const

/** What the follow-up text may use: its own details and the three the server fills. */
const DETAIL_LIST = bracedList(FOLLOWUP_DETAILS.map((detail) => detail.token))

export function FollowupSMSTab() {
  // The clinic's name as every patient text says it: Clinic Info's Short name.
  const clinicName = useClinicSmsName()
  const { confirm, confirmDialog } = useConfirm()
  // Blank means "use the clinic's sender name" (set on the Hubtel page); the box is an override.
  const [from, setFrom] = useState('')
  const [messageTemplate, setMessageTemplate] = useState(
    `Hello {{name}}, this is a follow-up from your recent {{type}} appointment on {{date}}. How are you feeling? Please reply if you have any concerns. - ${clinicName}`
  )
  const [sendingTo, setSendingTo] = useState<string | null>(null)
  // Sending doesn't change eligibility server-side, so "remove from list after
  // sending" is a client-only filter over the fetched list, not a refetch.
  const [sentIds, setSentIds] = useState<Set<string>>(new Set())

  const appointmentsQuery = useApiQuery<FollowupAppointment[]>(
    FOLLOWUP_APPOINTMENTS_KEY,
    getFollowupAppointments
  )
  const appointments = (appointmentsQuery.data ?? []).filter((a) => !sentIds.has(a.appointmentId))
  const loadingAppointments = appointmentsQuery.isLoading

  const sendMutation = useApiMutation(
    (vars: {
      recipients: Array<{
        phone: string
        message: string
        patientId?: string
        patientName?: string
      }>
      from?: string
    }) => sendSMS(vars.recipients, vars.from, 'followup')
  )
  const isLoading = sendMutation.isPending

  // What the text uses that this tab cannot fill: the patient would see it typed out as it is, so
  // nothing is sent until it is removed (as Bulk SMS does).
  const unfillable = unfillableForTab(messageTemplate, FOLLOWUP_DETAILS)
  const unfillableNotice = unfillable.length
    ? `Follow-up messages can only use ${DETAIL_LIST}; the patient would see ${seenAsTyped(unfillable)}. Remove ${itOrThem(unfillable)} to send.`
    : ''

  // The tab fills its own details; the server fills the patient's first name, full name and the
  // clinic's name (it needs the patient's name sent along, below).
  const generateMessage = (appointment: FollowupAppointment) =>
    fillTabDetails(messageTemplate, {
      name: appointment.patientName,
      type: appointment.typeLabel ?? appointment.appointmentType,
      date: format(new Date(appointment.appointmentDate), 'MMM d, yyyy'),
    })

  const handleSend = async (appointment: FollowupAppointment) => {
    if (!appointment.phone) {
      toast.error('Patient does not have a phone number')
      return
    }
    if (unfillableNotice) {
      toast.error(unfillableNotice)
      return
    }

    setSendingTo(appointment.appointmentId)
    try {
      await sendMutation.mutateAsync({
        recipients: [
          {
            phone: appointment.phone,
            message: generateMessage(appointment),
            patientId: appointment.patientId,
            patientName: appointment.patientName,
          },
        ],
        from: senderForSend(from),
      })
      toast.success(`Follow-up SMS sent to ${appointment.patientName}`)
      setSentIds((prev) => new Set(prev).add(appointment.appointmentId))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to send SMS')
    } finally {
      setSendingTo(null)
    }
  }

  const handleSendAll = async () => {
    const appointmentsWithPhone = appointments.filter((a) => a.phone)

    if (appointmentsWithPhone.length === 0) {
      toast.error('No appointments with phone numbers to send SMS')
      return
    }
    if (unfillableNotice) {
      toast.error(unfillableNotice)
      return
    }

    const recipients = appointmentsWithPhone.map((appointment) => ({
      phone: appointment.phone!,
      message: generateMessage(appointment),
      patientId: appointment.patientId,
      patientName: appointment.patientName,
    }))

    // One button, many real texts that cost credit and cannot be recalled: ask first (UX-7).
    if (!(await confirm(sendConfirmation(recipients.length)))) return

    try {
      await sendMutation.mutateAsync({ recipients, from: senderForSend(from) })
      toast.success(
        `Follow-up SMS sent to ${recipients.length} ${recipients.length === 1 ? 'patient' : 'patients'}`
      )
      setSentIds((prev) => {
        const next = new Set(prev)
        for (const appointment of appointmentsWithPhone) next.add(appointment.appointmentId)
        return next
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to send SMS')
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Follow-up SMS</CardTitle>
          <CardDescription>
            Send follow-up messages to patients who completed appointments in the last 7 days.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <SenderNameField id="from-followup" value={from} onChange={setFrom} />

          <div className="space-y-2">
            <Label htmlFor="message-template-followup">Message Template</Label>
            <Textarea
              id="message-template-followup"
              value={messageTemplate}
              onChange={(e) => setMessageTemplate(e.target.value)}
              placeholder="Hello {{name}}, this is a follow-up..."
              rows={4}
            />
            <DetailChips details={FOLLOWUP_DETAILS} />
            <p className="text-xs text-muted-foreground">{messageTemplate.length} characters</p>
            {/* Always rendered (empty when all is well), so a screen reader is told when the
                notice changes, not on every keystroke. */}
            <div id="followup-sms-unfillable" role="status" aria-live="polite">
              {unfillableNotice && (
                <p className="text-sm text-destructive-text">{unfillableNotice}</p>
              )}
            </div>
          </div>

          {loadingAppointments ? (
            <div className="text-center py-8">
              <Loader2 className="h-6 w-6 animate-spin mx-auto mb-2" />
              <p className="text-muted-foreground">Loading follow-up appointments...</p>
            </div>
          ) : appointments.length === 0 ? (
            <div className="text-center py-8 border rounded-lg">
              <p className="text-muted-foreground">No completed appointments in the last 7 days.</p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  {appointments.length} {appointments.length === 1 ? 'appointment' : 'appointments'}{' '}
                  for follow-up
                </p>
                <Button
                  onClick={handleSendAll}
                  disabled={
                    isLoading ||
                    appointments.filter((a) => a.phone).length === 0 ||
                    !!unfillableNotice
                  }
                  aria-describedby="followup-sms-unfillable"
                  size="sm"
                >
                  {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Send All
                </Button>
              </div>

              <div className="border rounded-lg">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Patient</TableHead>
                      <TableHead>Appointment Date</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Phone</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {appointments.map((appointment) => (
                      <TableRow key={appointment.appointmentId}>
                        <TableCell className="font-medium">{appointment.patientName}</TableCell>
                        <TableCell>
                          {format(new Date(appointment.appointmentDate), "MMM d, yyyy 'at' h:mm a")}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">
                            {appointment.typeLabel ?? appointment.appointmentType}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {appointment.phone || (
                            <span className="text-muted-foreground">No phone</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            onClick={() => handleSend(appointment)}
                            disabled={
                              isLoading ||
                              !appointment.phone ||
                              sendingTo === appointment.appointmentId ||
                              !!unfillableNotice
                            }
                          >
                            {isLoading && sendingTo === appointment.appointmentId ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <>
                                <Send className="h-4 w-4 mr-2" />
                                Send
                              </>
                            )}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      {confirmDialog}
    </div>
  )
}
