import { Input } from '@/shared/components/ui/input'
import { Label } from '@/shared/components/ui/label'

/**
 * The optional "From" box on the SMS forms. Blank — the default — means "use the clinic's sender
 * name" (the Hubtel page holds it). A sender name longer than 11 characters is rejected by Hubtel
 * after the screen has already said "queued", so the box holds at most 11 (as the Hubtel page's does).
 */
export function SenderNameField({
  id,
  value,
  onChange,
}: {
  id: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>From (Sender Name)</Label>
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={11}
        placeholder="Leave blank to use the clinic's sender name"
        aria-describedby={`${id}-hint`}
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        At most 11 characters. Patients see it as the sender.
      </p>
    </div>
  )
}
