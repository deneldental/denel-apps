/**
 * Would the browser ask "Leave site?" right now? It asks when a `beforeunload` listener cancels the
 * event, which is what `useFormDirtyGuard` arms while a form is open and changed (Task 8.13). Not a
 * test itself.
 */
export function browserAsks(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
