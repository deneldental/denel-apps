import { BULK_SMS_PLACEHOLDERS, bracedList, fillBulkSms, unsupportedForBulk } from '@denel/utils'
import { Eye, Loader2 } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AudienceBuilderPanel } from '@/features/crm/components/audience-builder-panel'
import { SenderNameField } from '@/features/messaging/components/sender-name-field'
import { patientCount, sendConfirmation } from '@/features/messaging/lib/send-confirmation'
import { sendOutcome } from '@/features/messaging/lib/send-outcome'
import { senderForSend } from '@/features/messaging/lib/sender'
import type { AudienceRecipient } from '@/lib/actions/crm'
import { sendSMS } from '@/lib/actions/sms'
import { api } from '@/lib/api-client'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import {
  TemplateSelectItems,
  UnavailableTemplatesNote,
} from '@/shared/components/template-select-items'
import { Button } from '@/shared/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/components/ui/card'
import { Checkbox } from '@/shared/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/shared/components/ui/dialog'
import { Label } from '@/shared/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select'
import { Textarea } from '@/shared/components/ui/textarea'
import { useClinicSmsName } from '@/shared/hooks/use-clinic-sms-name'
import { useConfirm } from '@/shared/hooks/use-confirm'
import { seenAsTyped } from '@/shared/utils/sms-details-copy'
import { smsCounterText, smsLength } from '@/shared/utils/sms-length'

/** Bulk fills only these three, written `{x}` or `{{x}}` (the server's sendSMS, review I5). */
const BULK_LIST = bracedList(BULK_SMS_PLACEHOLDERS.map((p) => p.token))
const canBulkFill = (text: string) => unsupportedForBulk(text).length === 0

export function BulkSMSTab() {
  const clinicName = useClinicSmsName()
  const { confirm, confirmDialog } = useConfirm()
  // Blank means "use the clinic's sender name" (set on the Hubtel page); the box is an override.
  const [from, setFrom] = useState('')
  const [message, setMessage] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const [selectedTemplate, setSelectedTemplate] = useState<string>('none')

  const [recipients, setRecipients] = useState<AudienceRecipient[]>([])
  const [selectedRecipients, setSelectedRecipients] = useState<Set<string>>(new Set())

  const templatesQuery = useApiQuery<any[]>(queryKeys.reminderTemplates.list(), () =>
    api.get<any[]>('/api/reminder-templates')
  )
  // filter out inactive templates if needed, or just show all
  const templates = (templatesQuery.data ?? []).filter((t: any) => t.isActive)

  // Not `useApiMutation`: it hands back only the answer's `data`, and the server's answer to a send is
  // its counts - how many it queued, how many it left out (final review R2-1).
  const [isLoading, setIsLoading] = useState(false)

  const handleResolved = useCallback((next: AudienceRecipient[]) => {
    setRecipients(next)
    setSelectedRecipients(new Set(next.map((r) => r.patientId)))
  }, [])

  const finalRecipients = recipients.filter((r) => selectedRecipients.has(r.patientId))

  // What the message uses that a bulk message cannot fill: it would reach every recipient typed out
  // as it is, so the message is not sent until it is removed.
  const unfillable = unsupportedForBulk(message)
  const unfillableNotice = unfillable.length
    ? `Bulk messages can only use ${BULK_LIST}; the patient would see ${seenAsTyped(unfillable)}. Remove ${unfillable.length > 1 ? 'them' : 'it'} to send.`
    : ''

  const handleSend = async () => {
    if (finalRecipients.length === 0) {
      toast.error('Please select at least one recipient')
      return
    }

    const trimmed = message.trim()
    if (!trimmed) {
      toast.error('Please enter a message')
      return
    }
    if (unfillableNotice) {
      toast.error(unfillableNotice)
      return
    }

    const payload = finalRecipients.map((r) => ({
      phone: r.phone,
      message: trimmed,
      patientId: r.patientId,
      patientName: r.patientName,
    }))

    // Real texts are on and cost credit, and a sent text cannot be recalled: ask first (UX-7).
    if (!(await confirm(sendConfirmation(payload.length)))) return

    setIsLoading(true)
    try {
      const res = await sendSMS(payload, senderForSend(from), 'bulk')
      if (!res.success) {
        toast.error(res.error || 'Failed to send SMS')
        return
      }
      // What the server did: patients who asked not to be contacted are left out, and a batch with
      // nobody left sends nothing. The message is kept when nothing went out.
      const outcome = sendOutcome(res, payload.length, (n) => `Text queued for ${patientCount(n)}.`)
      if (outcome.kind === 'nothing') {
        toast.warning(outcome.text)
        return
      }
      toast.success(outcome.text)
      setMessage('')
      setSelectedTemplate('none')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to send SMS')
    } finally {
      setIsLoading(false)
    }
  }

  const MAX_LENGTH = 765

  const insertPlaceholder = (placeholder: string) => {
    const el = textareaRef.current
    if (!el) {
      setMessage(message + placeholder)
      return
    }
    const start = el.selectionStart
    const end = el.selectionEnd
    const text = message
    const before = text.substring(0, start)
    const after = text.substring(end, text.length)
    setMessage(before + placeholder + after)

    // reset selection after render
    setTimeout(() => {
      el.focus()
      el.setSelectionRange(start + placeholder.length, start + placeholder.length)
    }, 0)

    if (selectedTemplate !== 'none') setSelectedTemplate('none')
  }

  // Exactly what the server fills (single or double braces, any capitals); the clinic's name is
  // Clinic Info's Short name, not the sender name.
  const getPreviewMessage = () =>
    fillBulkSms(message, {
      firstName: 'John',
      patientName: 'John Mensah',
      clinicName,
    })

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Bulk SMS</CardTitle>
          <CardDescription>
            Send personalized SMS messages to multiple recipients based on filters.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <SenderNameField id="from" value={from} onChange={setFrom} />

          <div className="space-y-4">
            <Label className="text-base font-semibold">Audience Selection</Label>
            <AudienceBuilderPanel onResolved={handleResolved} />
          </div>

          {recipients.length > 0 && (
            <div className="space-y-2 rounded-lg border bg-muted/10 p-4">
              <div className="flex items-center justify-between mb-2">
                <Label className="text-xs font-medium text-muted-foreground">
                  Select Recipients ({finalRecipients.length}/{recipients.length})
                </Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 text-xs"
                  onClick={() => {
                    if (selectedRecipients.size === recipients.length) {
                      setSelectedRecipients(new Set())
                    } else {
                      setSelectedRecipients(new Set(recipients.map((r) => r.patientId)))
                    }
                  }}
                >
                  {selectedRecipients.size === recipients.length ? 'Deselect All' : 'Select All'}
                </Button>
              </div>
              <div className="max-h-60 overflow-y-auto space-y-1">
                {recipients.map((r) => (
                  <label
                    key={r.patientId}
                    className="flex items-center space-x-2 p-1 hover:bg-accent rounded text-sm cursor-pointer"
                  >
                    <Checkbox
                      checked={selectedRecipients.has(r.patientId)}
                      onCheckedChange={(checked) => {
                        const next = new Set(selectedRecipients)
                        if (checked) next.add(r.patientId)
                        else next.delete(r.patientId)
                        setSelectedRecipients(next)
                      }}
                    />
                    <span>
                      {r.patientName}{' '}
                      <span className="text-muted-foreground text-xs">({r.phone})</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="sms-template">Message Template</Label>
            <Select
              value={selectedTemplate}
              onValueChange={(val) => {
                setSelectedTemplate(val)
                if (val !== 'none') {
                  const tpl = templates.find((t) => t.id === val)
                  if (tpl) {
                    // sms templates use either single braces or double braces, let's normalize to double braces for the UI placeholders
                    let msg = tpl.messageTemplate
                    msg = msg.replace(/\{firstName\}/g, '{{firstName}}')
                    msg = msg.replace(/\{clinicName\}/g, '{{clinicName}}')
                    setMessage(msg)
                  }
                }
              }}
            >
              <SelectTrigger id="sms-template" aria-describedby="sms-template-unavailable">
                <SelectValue placeholder="Select a template..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No template (Custom message)</SelectItem>
                <TemplateSelectItems
                  templates={templates}
                  canFill={canBulkFill}
                  reason="needs details a bulk message can't fill"
                />
              </SelectContent>
            </Select>
            <UnavailableTemplatesNote
              id="sms-template-unavailable"
              templates={templates}
              canFill={canBulkFill}
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="message">Message Content</Label>
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="ghost" size="sm" className="h-8 text-xs">
                    <Eye className="w-4 h-4 mr-2" />
                    Preview
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Message Preview</DialogTitle>
                  </DialogHeader>
                  <div className="bg-muted p-4 rounded-lg text-sm whitespace-pre-wrap">
                    {getPreviewMessage() || (
                      <span className="text-muted-foreground italic">Message is empty...</span>
                    )}
                  </div>
                </DialogContent>
              </Dialog>
            </div>

            <Textarea
              id="message"
              ref={textareaRef}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value)
                if (selectedTemplate !== 'none') setSelectedTemplate('none')
              }}
              placeholder="Enter your message here..."
              rows={5}
              maxLength={MAX_LENGTH}
            />

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mt-1">
              <div className="flex flex-wrap gap-2 items-center">
                <span className="text-xs text-muted-foreground mr-1">Insert:</span>
                {BULK_SMS_PLACEHOLDERS.map((p) => (
                  <Button
                    key={p.token}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 text-xs font-normal"
                    title={p.label}
                    aria-label={`Insert {{${p.token}}}`}
                    onClick={() => insertPlaceholder(`{{${p.token}}}`)}
                  >
                    {`{{${p.token}}}`}
                  </Button>
                ))}
              </div>
              <p
                className={
                  smsLength(message.trim()).segments > 2
                    ? 'text-xs text-warning'
                    : 'text-xs text-muted-foreground'
                }
              >
                {smsCounterText(message.trim(), MAX_LENGTH)}
              </p>
            </div>
            {/* Always rendered (empty when all is well), so a screen reader is told when the
                notice changes, not on every keystroke. */}
            <div id="bulk-sms-unfillable" role="status" aria-live="polite">
              {unfillableNotice && (
                <p className="text-sm text-destructive-text">{unfillableNotice}</p>
              )}
            </div>
          </div>

          <Button
            onClick={handleSend}
            disabled={
              isLoading ||
              finalRecipients.length === 0 ||
              message.trim().length === 0 ||
              unfillable.length > 0
            }
            aria-describedby="bulk-sms-unfillable"
            className="w-full"
          >
            {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Send to {patientCount(finalRecipients.length)}
          </Button>
        </CardContent>
      </Card>
      {confirmDialog}
    </div>
  )
}
