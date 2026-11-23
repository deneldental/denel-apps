/**
 * A problem with one box of a form, written under the box (fix batch F2a, UX-27).
 *
 * The specialist forms used to answer a bad entry with a toast in the corner, which marked no box and
 * left the keyboard where it was; a screen reader user heard a sentence with no field attached. A
 * problem is now written under the box it is about, announced when it appears (`role="alert"`), the
 * box says it is invalid (`aria-invalid`, pointing at the sentence with `aria-describedby`), and focus
 * goes to the first box with a problem.
 */

/** The sentence under a box; nothing when there is no problem. Give the box `aria-describedby={id}`. */
export function FieldProblem({ id, children }: { id: string; children?: string | null }) {
  if (!children) return null
  return (
    <p id={id} role="alert" className="text-sm text-destructive-text">
      {children}
    </p>
  )
}

/** Every element id that describes a box: its hint, and its problem while there is one. */
export function describedBy(...ids: Array<string | false | null | undefined>): string | undefined {
  const present = ids.filter((id): id is string => typeof id === 'string' && id !== '')
  return present.length > 0 ? present.join(' ') : undefined
}

/** Move the keyboard to a box by its id (the first one with a problem). */
export function focusField(id: string): void {
  document.getElementById(id)?.focus()
}
