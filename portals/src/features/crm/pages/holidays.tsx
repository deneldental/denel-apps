import {
  BULK_SMS_PLACEHOLDERS,
  bracedList,
  fillBulkSms,
  firstNameOf,
  formatDateTime,
  unsupportedForBulk,
} from '@denel/utils'
import { PartyPopper, RefreshCw, Send } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  optedOutSentence,
  patientCount,
  sendConfirmation,
} from '@/features/messaging/lib/send-confirmation'
import { type SendAnswer, sendOutcome } from '@/features/messaging/lib/send-outcome'
import { api } from '@/lib/api-client'
import { LoadFailedNotice } from '@/shared/components/load-failed-notice'
import {
  TemplateSelectItems,
  UnavailableTemplatesNote,
} from '@/shared/components/template-select-items'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select'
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
import { useSubmitGuard } from '@/shared/hooks/use-submit-guard'
import { surfaceApiError } from '@/shared/lib/api-error'
import { seenAsTyped } from '@/shared/utils/sms-details-copy'
import { smsCounterText } from '@/shared/utils/sms-length'

type ReminderTemplate = {
  id: string
  name: string
  messageTemplate: string
  isActive: boolean
}

/** A row of GET /api/sms/messages: the sms_messages columns plus the joined patient name. */
type SmsMessage = {
  id: string
  recipient: string
  content: string
  patient: { id: string; name: string } | null
  status: string
  sentAt: string | null
  createdAt: string
}

/** What a holiday message needs of a row of GET /api/patients (the list returns whole rows). */
type PatientRow = {
  id: string
  name: string
  phone?: string
  /** A child is texted at the guardian's number when there is one (the server's own rule). */
  isChild?: boolean
  guardianPhone?: string
  /** The patient asked not to be contacted (the DPA opt-out). */
  doNotContact?: boolean
}

/**
 * The number a text to this patient goes to: the guardian's for a child who has one, else the
 * patient's own - the server's rule (`contactPhoneOf`), so a child who also has a number of their
 * own is still texted at the guardian's (final review R3a-03). Falls back to the other number when
 * the first is blank, as the page always did.
 */
function holidayPhoneOf(patient: PatientRow): string {
  const own = patient.phone?.trim() ?? ''
  const guardian = patient.guardianPhone?.trim() ?? ''
  if (patient.isChild && guardian) return guardian
  return own || guardian
}

/** What a holiday message can fill: the same three as Bulk SMS, which sends it. */
const BULK_LIST = bracedList(BULK_SMS_PLACEHOLDERS.map((p) => p.token))
const canBulkFill = (text: string) => unsupportedForBulk(text).length === 0

/** The longest holiday message the box takes (six texts of the 153-character kind). */
const MAX_LENGTH = 918

/** Basic phone number sanity check: must start with + or digit, contain only digits/spaces/dashes/parens, min 7 digits. */
const PHONE_RE = /^\+?[\d\s\-().]{7,20}$/

export default function HolidaysPage() {
  const [templates, setTemplates] = useState<ReminderTemplate[]>([])
  const [templatesFailed, setTemplatesFailed] = useState(false)
  const [selectedTemplateId, setSelectedTemplateId] = useState('')
  const [message, setMessage] = useState('')
  const { isSubmitting, submit } = useSubmitGuard()
  const { confirm, confirmDialog } = useConfirm()
  const [history, setHistory] = useState<SmsMessage[]>([])
  const [loadingHistory, setLoadingHistory] = useState(true)
  // A failed read of the history must not look like "No SMS history yet." (UX-6).
  const [historyFailed, setHistoryFailed] = useState(false)
  // The clinic's name as every patient text says it: Clinic Info's Short name.
  const clinicName = useClinicSmsName()

  // Anything else the message uses would reach every patient typed out as it is.
  const unfillable = unsupportedForBulk(message)
  const unfillableNotice = unfillable.length
    ? `Holiday messages can only use ${BULK_LIST}; patients would see ${seenAsTyped(unfillable)}. Remove ${unfillable.length > 1 ? 'them' : 'it'} to send.`
    : ''

  const loadTemplates = useCallback(async () => {
    setTemplatesFailed(false)
    try {
      const res = await api.get<ReminderTemplate[]>('/api/reminder-templates')
      if (res.success && res.data) setTemplates(res.data.filter((t) => t.isActive))
      else setTemplatesFailed(true)
    } catch {
      setTemplatesFailed(true)
    }
  }, [])

  useEffect(() => {
    void loadTemplates()
  }, [loadTemplates])

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true)
    try {
      const res = await api.get<SmsMessage[]>('/api/sms/messages')
      if (res.success && res.data) {
        setHistory(res.data)
        setHistoryFailed(false)
      } else {
        setHistoryFailed(true)
      }
    } catch {
      setHistoryFailed(true)
    }
    setLoadingHistory(false)
  }, [])

  useEffect(() => {
    loadHistory()
  }, [loadHistory])

  function selectTemplate(templateId: string) {
    setSelectedTemplateId(templateId)
    const tpl = templates.find((t) => t.id === templateId)
    // The template's details stay in the message: they are filled for each patient on sending.
    if (tpl) setMessage(tpl.messageTemplate)
  }

  async function sendToAll() {
    if (!message.trim()) {
      toast.error('Enter a message first')
      return
    }
    if (unfillableNotice) {
      toast.error(unfillableNotice)
      return
    }

    // Fetch patients first so we can show recipient count in the confirm dialog
    const patientsRes = await api.get<PatientRow[]>('/api/patients')
    if (!patientsRes.success || !patientsRes.data) {
      surfaceApiError(patientsRes, 'Failed to fetch patients')
      return
    }
    const withPhone = patientsRes.data
      .map((patient) => ({ patient, phone: holidayPhoneOf(patient) }))
      .filter(({ phone }) => PHONE_RE.test(phone))
    // A patient who asked not to be contacted gets no broadcast.
    const contactable = withPhone.filter(({ patient }) => !patient.doNotContact)
    const leftOut = withPhone.length - contactable.length
    const recipients = contactable.map(({ patient, phone }) => ({
      phone,
      // Each patient's own details, with the same rule as the server's Bulk fill.
      message: fillBulkSms(message, {
        firstName: firstNameOf(patient.name),
        patientName: patient.name || 'Patient',
        clinicName,
      }),
      patientId: patient.id,
    }))

    if (recipients.length === 0) {
      toast.error('No patients with valid phone numbers found')
      return
    }

    const question = sendConfirmation(recipients.length)
    const description = [question.description, optedOutSentence(leftOut)].filter(Boolean).join(' ')
    if (!(await confirm({ ...question, description }))) return

    await submit(async () => {
      // No sender of its own: the server sends under the clinic's sender name (the Hubtel page,
      // P1-06). The clinic's name here (12 characters) is not a valid sender name anyway.
      const res = await api.post<unknown>('/api/sms/send', { recipients, type: 'bulk' })
      if (res.success) {
        // What the server did: patients who asked not to be contacted since the list was read are
        // left out, and a batch with nobody left sends nothing (final review R2-1 / R3a-05).
        const outcome = sendOutcome(
          res as SendAnswer,
          recipients.length,
          (n) => `Holiday text queued for ${patientCount(n)}.`
        )
        if (outcome.kind === 'nothing') toast.warning(outcome.text)
        else toast.success(outcome.text)
        loadHistory()
      } else {
        surfaceApiError(res, 'Failed to send SMS')
      }
    })
  }

  const statusVariant = (status: string) => {
    if (status === 'delivered' || status === 'sent') return 'success'
    if (status === 'failed') return 'destructive'
    return 'secondary'
  }

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary shrink-0">
          <PartyPopper className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Holidays</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Broadcast holiday greetings or clinic closure notices to all patients.
          </p>
        </div>
      </div>

      {/* Compose */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Compose Holiday Message</CardTitle>
          <CardDescription>
            Select a template or write a custom message and send to all patients at once.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="holiday-template">Template</Label>
            <Select value={selectedTemplateId} onValueChange={selectTemplate}>
              <SelectTrigger id="holiday-template" aria-describedby="holiday-template-unavailable">
                <SelectValue placeholder="Start from a saved template (optional)" />
              </SelectTrigger>
              <SelectContent>
                {templates.length === 0 ? (
                  <SelectItem value="_none" disabled>
                    {templatesFailed ? 'Could not load templates' : 'No templates found'}
                  </SelectItem>
                ) : (
                  <TemplateSelectItems
                    templates={templates}
                    canFill={canBulkFill}
                    reason="needs details a bulk message can't fill"
                  />
                )}
              </SelectContent>
            </Select>
            <UnavailableTemplatesNote
              id="holiday-template-unavailable"
              templates={templates}
              canFill={canBulkFill}
            />
            {templatesFailed && (
              <LoadFailedNotice
                message="Could not load the templates."
                onRetry={() => void loadTemplates()}
              />
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="holiday-message">Message</Label>
            <Textarea
              id="holiday-message"
              value={message}
              onChange={(e) => {
                setMessage(e.target.value)
                // Once the text is edited it is no longer that template's text.
                if (selectedTemplateId) setSelectedTemplateId('')
              }}
              rows={4}
              maxLength={MAX_LENGTH}
              placeholder="Type a holiday message, e.g. Happy holidays {firstName}, from all of us at {clinicName}!"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                You can use:{' '}
                {BULK_SMS_PLACEHOLDERS.map((p, i) => (
                  <span key={p.token}>
                    {i > 0 && ', '}
                    <code className="text-xs" title={p.label}>{`{${p.token}}`}</code>
                  </span>
                ))}
              </p>
              <p className="text-xs tabular-nums text-muted-foreground">
                {smsCounterText(message, MAX_LENGTH)}
              </p>
            </div>
          </div>

          {/* Always rendered (empty when all is well), so a screen reader is told when it changes. */}
          <div id="holiday-unfillable" role="status" aria-live="polite">
            {unfillableNotice && (
              <p className="text-sm text-destructive-text">{unfillableNotice}</p>
            )}
          </div>

          <div className="flex justify-end">
            <Button
              onClick={sendToAll}
              disabled={isSubmitting || !message.trim() || unfillable.length > 0}
              aria-describedby="holiday-unfillable"
            >
              {isSubmitting ? (
                <>
                  <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                  Sending…
                </>
              ) : (
                <>
                  <Send className="mr-2 h-4 w-4" />
                  Send to all patients
                </>
              )}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* History */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <div>
            <CardTitle className="text-base">SMS History</CardTitle>
            <CardDescription>Recent bulk SMS messages sent to patients.</CardDescription>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={loadHistory}
            disabled={loadingHistory}
            aria-label="Refresh history"
          >
            <RefreshCw className={`h-4 w-4 ${loadingHistory ? 'animate-spin' : ''}`} />
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          {historyFailed && (
            <div className="p-4">
              <LoadFailedNotice
                message={
                  history.length > 0
                    ? 'Could not refresh the SMS history, so the list below may be out of date.'
                    : 'Could not load the SMS history.'
                }
                onRetry={loadHistory}
                retrying={loadingHistory}
              />
            </div>
          )}
          {(!historyFailed || history.length > 0) && (
            <div className="rounded-b-lg overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Recipient</TableHead>
                    <TableHead>Message</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Sent</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loadingHistory ? (
                    <TableRow>
                      <TableCell
                        colSpan={4}
                        className="py-8 text-center text-sm text-muted-foreground"
                      >
                        Loading…
                      </TableCell>
                    </TableRow>
                  ) : history.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={4}
                        className="py-8 text-center text-sm text-muted-foreground"
                      >
                        No SMS history yet.
                      </TableCell>
                    </TableRow>
                  ) : (
                    history.map((msg) => (
                      <TableRow key={msg.id}>
                        <TableCell className="text-sm">
                          <div>{msg.patient?.name || '—'}</div>
                          <div className="text-xs text-muted-foreground tabular-nums">
                            {msg.recipient}
                          </div>
                        </TableCell>
                        <TableCell className="max-w-xs">
                          <p className="text-sm line-clamp-2">{msg.content}</p>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={statusVariant(msg.status) as any}
                            className="capitalize text-[10px]"
                          >
                            {msg.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                          {formatDateTime(msg.sentAt ?? msg.createdAt) || '—'}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
      {confirmDialog}
    </div>
  )
}
