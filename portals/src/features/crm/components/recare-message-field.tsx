import {
  bracedList,
  FREE_FORM_PLACEHOLDERS,
  previewSms,
  unsupportedPlaceholders,
} from '@denel/utils'
import { DetailChips } from '@/features/messaging/components/detail-chips'
import { Label } from '@/shared/components/ui/label'
import { Textarea } from '@/shared/components/ui/textarea'
import { useClinicSmsName } from '@/shared/hooks/use-clinic-sms-name'
import { itOrThem, seenAsTyped } from '@/shared/utils/sms-details-copy'

/** What a reminder can say: the five details the scheduler fills, written `{x}`. */
const DETAIL_LIST = bracedList(FREE_FORM_PLACEHOLDERS.map((detail) => detail.token))

/**
 * What the recare message uses that the scheduler cannot fill, as typed, once each. The message is
 * sent later with those five details only, so anything else (`{name}`, `{{firstName}}`) would reach
 * the patient typed out as it is (batch B2, 3-8). The server refuses the same text.
 */
export function unfillableInRecareMessage(text: string): string[] {
  return unsupportedPlaceholders(null, text)
}

/** The sentence under the box for a message that cannot be saved, or '' for one that can. */
export function recareMessageNotice(text: string): string {
  const unfillable = unfillableInRecareMessage(text)
  if (unfillable.length === 0) return ''
  return `Recare messages can only use ${DETAIL_LIST}; the patient would see ${seenAsTyped(unfillable)}. Remove ${itOrThem(unfillable)} to save.`
}

/**
 * The "Custom message" box of a recare plan: the details it can use, the text as a patient would
 * read it, and a notice (not a toast) for a message the scheduler cannot fill. Blank means the
 * default reminder template.
 */
export function RecareMessageField({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  // The clinic's name as every patient text says it (Clinic Info's Short name).
  const clinicName = useClinicSmsName()
  const notice = recareMessageNotice(value)

  return (
    <div className="space-y-1.5">
      <Label htmlFor="recare-msg">
        Custom message <span className="text-muted-foreground font-normal">(optional)</span>
      </Label>
      <Textarea
        id="recare-msg"
        rows={3}
        maxLength={500}
        placeholder="Leave blank to use the default reminder template…"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={notice ? true : undefined}
        aria-describedby="recare-msg-notice"
      />
      <DetailChips details={FREE_FORM_PLACEHOLDERS} spelling="single" />
      {value.trim() && (
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground/80">How it reads:</span>{' '}
          <span>{previewSms(null, value, { clinicName })}</span>
        </p>
      )}
      {/* Always rendered (empty when all is well), so a screen reader is told when the notice
          changes, not on every keystroke. */}
      <div id="recare-msg-notice" role="status" aria-live="polite">
        {notice && <p className="text-sm text-destructive-text">{notice}</p>}
      </div>
    </div>
  )
}
