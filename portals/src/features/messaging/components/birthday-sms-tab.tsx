import { bracedList } from '@denel/utils'
import { format } from 'date-fns'
import { Loader2, Send } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { DetailChips } from '@/features/messaging/components/detail-chips'
import { SenderNameField } from '@/features/messaging/components/sender-name-field'
import {
  BIRTHDAY_DETAILS,
  fillTabDetails,
  unfillableForTab,
} from '@/features/messaging/lib/message-details'
import { sendConfirmation } from '@/features/messaging/lib/send-confirmation'
import { senderForSend } from '@/features/messaging/lib/sender'
import { getUpcomingBirthdays, sendSMS } from '@/lib/actions/sms'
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

interface BirthdayPatient {
  patientId: string
  patientName: string
  phone: string | null
  dateOfBirth: Date | null
  birthdayDate: string
  daysUntil: number
  age: number
}

const BIRTHDAYS_KEY = ['messaging', 'sms', 'birthdays'] as const

/** What the birthday text may use: its own details and the three the server fills. */
const DETAIL_LIST = bracedList(BIRTHDAY_DETAILS.map((detail) => detail.token))

export function BirthdaySMSTab() {
  // The clinic's name as every patient text says it: Clinic Info's Short name.
  const clinicName = useClinicSmsName()
  const { confirm, confirmDialog } = useConfirm()
  // Blank means "use the clinic's sender name" (set on the Hubtel page); the box is an override.
  const [from, setFrom] = useState('')
  const [messageTemplate, setMessageTemplate] = useState(
    `Happy Birthday {{name}}! Wishing you a wonderful day filled with joy and happiness. - ${clinicName}`
  )
  const [sendingTo, setSendingTo] = useState<string | null>(null)
  // Sending doesn't change eligibility server-side, so "remove from list after
  // sending" is a client-only filter over the fetched list, not a refetch.
  const [sentIds, setSentIds] = useState<Set<string>>(new Set())

  const birthdaysQuery = useApiQuery<BirthdayPatient[]>(BIRTHDAYS_KEY, getUpcomingBirthdays)
  const birthdays = (birthdaysQuery.data ?? []).filter((b) => !sentIds.has(b.patientId))
  const loadingBirthdays = birthdaysQuery.isLoading

  const sendMutation = useApiMutation(
    (vars: {
      recipients: Array<{
        phone: string
        message: string
        patientId?: string
        patientName?: string
      }>
      from?: string
    }) => sendSMS(vars.recipients, vars.from, 'birthday')
  )
  const isLoading = sendMutation.isPending

  // What the text uses that this tab cannot fill: the patient would see it typed out as it is, so
  // nothing is sent until it is removed (as Bulk SMS does).
  const unfillable = unfillableForTab(messageTemplate, BIRTHDAY_DETAILS)
  const unfillableNotice = unfillable.length
    ? `Birthday messages can only use ${DETAIL_LIST}; the patient would see ${seenAsTyped(unfillable)}. Remove ${itOrThem(unfillable)} to send.`
    : ''

  // The tab fills its own details; the server fills the patient's first name, full name and the
  // clinic's name (it needs the patient's name sent along, below).
  const generateMessage = (patient: BirthdayPatient) =>
    fillTabDetails(messageTemplate, { name: patient.patientName, age: String(patient.age) })

  const handleSend = async (patient: BirthdayPatient) => {
    if (!patient.phone) {
      toast.error('Patient does not have a phone number')
      return
    }
    if (unfillableNotice) {
      toast.error(unfillableNotice)
      return
    }

    setSendingTo(patient.patientId)
    try {
      await sendMutation.mutateAsync({
        recipients: [
          {
            phone: patient.phone,
            message: generateMessage(patient),
            patientId: patient.patientId,
            patientName: patient.patientName,
          },
        ],
        from: senderForSend(from),
      })
      toast.success(`Birthday SMS sent to ${patient.patientName}`)
      setSentIds((prev) => new Set(prev).add(patient.patientId))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to send SMS')
    } finally {
      setSendingTo(null)
    }
  }

  const handleSendAll = async () => {
    const patientsWithPhone = birthdays.filter((b) => b.phone)

    if (patientsWithPhone.length === 0) {
      toast.error('No patients with phone numbers to send SMS')
      return
    }
    if (unfillableNotice) {
      toast.error(unfillableNotice)
      return
    }

    const recipients = patientsWithPhone.map((patient) => ({
      phone: patient.phone!,
      message: generateMessage(patient),
      patientId: patient.patientId,
      patientName: patient.patientName,
    }))

    // One button, many real texts that cost credit and cannot be recalled: ask first (UX-7).
    if (!(await confirm(sendConfirmation(recipients.length)))) return

    try {
      await sendMutation.mutateAsync({ recipients, from: senderForSend(from) })
      toast.success(
        `Birthday SMS sent to ${recipients.length} ${recipients.length === 1 ? 'patient' : 'patients'}`
      )
      setSentIds((prev) => {
        const next = new Set(prev)
        for (const patient of patientsWithPhone) next.add(patient.patientId)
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
          <CardTitle>Birthday SMS</CardTitle>
          <CardDescription>
            Send birthday wishes to patients with upcoming birthdays (next 30 days).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <SenderNameField id="from-birthday" value={from} onChange={setFrom} />

          <div className="space-y-2">
            <Label htmlFor="message-template">Message Template</Label>
            <Textarea
              id="message-template"
              value={messageTemplate}
              onChange={(e) => setMessageTemplate(e.target.value)}
              placeholder="Happy Birthday {{name}}! ..."
              rows={4}
            />
            <DetailChips details={BIRTHDAY_DETAILS} />
            <p className="text-xs text-muted-foreground">{messageTemplate.length} characters</p>
            {/* Always rendered (empty when all is well), so a screen reader is told when the
                notice changes, not on every keystroke. */}
            <div id="birthday-sms-unfillable" role="status" aria-live="polite">
              {unfillableNotice && (
                <p className="text-sm text-destructive-text">{unfillableNotice}</p>
              )}
            </div>
          </div>

          {loadingBirthdays ? (
            <div className="text-center py-8">
              <Loader2 className="h-6 w-6 animate-spin mx-auto mb-2" />
              <p className="text-muted-foreground">Loading upcoming birthdays...</p>
            </div>
          ) : birthdays.length === 0 ? (
            <div className="text-center py-8 border rounded-lg">
              <p className="text-muted-foreground">No upcoming birthdays in the next 30 days.</p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  {birthdays.length} upcoming {birthdays.length === 1 ? 'birthday' : 'birthdays'}
                </p>
                <Button
                  onClick={handleSendAll}
                  disabled={
                    isLoading || birthdays.filter((b) => b.phone).length === 0 || !!unfillableNotice
                  }
                  aria-describedby="birthday-sms-unfillable"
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
                      <TableHead>Birthday</TableHead>
                      <TableHead>Days Until</TableHead>
                      <TableHead>Age</TableHead>
                      <TableHead>Phone</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {birthdays.map((patient) => (
                      <TableRow key={patient.patientId}>
                        <TableCell className="font-medium">{patient.patientName}</TableCell>
                        <TableCell>
                          {format(new Date(patient.birthdayDate), 'MMM d, yyyy')}
                        </TableCell>
                        <TableCell>
                          <Badge variant={patient.daysUntil === 0 ? 'default' : 'secondary'}>
                            {patient.daysUntil === 0
                              ? 'Today'
                              : `${patient.daysUntil} day${patient.daysUntil === 1 ? '' : 's'}`}
                          </Badge>
                        </TableCell>
                        <TableCell>{patient.age} years</TableCell>
                        <TableCell>
                          {patient.phone || <span className="text-muted-foreground">No phone</span>}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            onClick={() => handleSend(patient)}
                            disabled={
                              isLoading ||
                              !patient.phone ||
                              sendingTo === patient.patientId ||
                              !!unfillableNotice
                            }
                          >
                            {isLoading && sendingTo === patient.patientId ? (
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
