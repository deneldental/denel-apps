import { SelectItem } from '@/shared/components/ui/select'

export type PickableTemplate = { id: string; name: string; messageTemplate: string }

/**
 * The options of a template picker, for a message that can fill only some details (walk P1-33,
 * review I5). A template whose text needs a detail this message cannot fill is still listed — so
 * the administrator can see it exists — but disabled, with the reason in its name. Inside a
 * `<SelectContent>`.
 *
 * Radix dims a disabled option to half strength, which left the reason at about 2:1 contrast. The
 * option keeps full strength, the template's name is dimmed on its own (only inside a disabled
 * option, so the picker's value, which shows the same text, is not), and the reason stays readable.
 * Pair every picker with an `UnavailableTemplatesNote`: Radix skips disabled options when arrowing
 * through the list, so a keyboard user would otherwise never meet the reason.
 */
export function TemplateSelectItems({
  templates,
  canFill,
  reason,
}: {
  templates: readonly PickableTemplate[]
  /** True when every detail the template's text uses can be filled by this message. */
  canFill: (text: string) => boolean
  /** Why a template is not offered, in plain words ("needs details a reminder can't fill"). */
  reason: string
}) {
  return (
    <>
      {templates.map((t) => {
        const fillable = canFill(t.messageTemplate)
        return (
          <SelectItem
            key={t.id}
            value={t.id}
            disabled={!fillable}
            className="group data-[disabled]:opacity-100"
          >
            <span className="group-data-[disabled]:opacity-50">{t.name}</span>
            {!fillable && <span className="ml-1 text-xs text-muted-foreground">— {reason}</span>}
          </SelectItem>
        )
      })}
    </>
  )
}

/** `“A”`, `“A” and “B”`, `“A”, “B” and “C”`. */
function quotedList(names: readonly string[]): string {
  const quoted = names.map((name) => `“${name}”`)
  if (quoted.length < 2) return quoted.join('')
  return `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`
}

/**
 * Under a template picker: which templates are not offered, and why. Always on the page (not only in
 * the open list), and meant to be pointed to with `aria-describedby` from the picker, so a screen
 * reader says it when the picker is focused. Renders an empty element — not nothing — when every
 * template can be offered, so that id always exists.
 */
export function UnavailableTemplatesNote({
  id,
  templates,
  canFill,
}: {
  /** The id the picker's `aria-describedby` points to. */
  id: string
  templates: readonly PickableTemplate[]
  canFill: (text: string) => boolean
}) {
  const unavailable = templates.filter((t) => !canFill(t.messageTemplate))
  return (
    <p id={id} hidden={unavailable.length === 0} className="text-xs text-muted-foreground">
      {unavailable.length > 0 &&
        `Not offered: ${quotedList(unavailable.map((t) => t.name))} — ${
          unavailable.length === 1 ? 'it needs' : 'they need'
        } details this message can't fill.`}
    </p>
  )
}
