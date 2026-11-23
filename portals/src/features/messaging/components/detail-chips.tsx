import type { SmsPlaceholder } from '@denel/utils'

/**
 * "You can use:" and the details a text can fill. Display only: the same list the screen checks the
 * message against.
 *
 * `spelling` is how the screen's sender takes them. Bulk SMS and the tabs built on it fill `{{x}}`
 * (the default); a reminder the scheduler sends fills `{x}` and only that — `{{x}}` would reach the
 * patient as `{Ama}`.
 */
export function DetailChips({
  details,
  spelling = 'double',
}: {
  details: readonly SmsPlaceholder[]
  spelling?: 'single' | 'double'
}) {
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
      <span>You can use:</span>
      {details.map((detail) => (
        <code
          key={detail.token}
          title={detail.label}
          className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground"
        >
          {spelling === 'single' ? `{${detail.token}}` : `{{${detail.token}}}`}
        </code>
      ))}
    </div>
  )
}
