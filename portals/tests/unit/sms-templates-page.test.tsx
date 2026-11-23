/**
 * CRM → SMS Templates (Fix batch F1: UX-6, UX-17, UX-18, UX-19, UX-29, UX-36).
 *
 * UX-6   a failed load looked like an empty library, with "Create first template" and the suggested
 *        "New Patient Welcome" — which may already exist;
 * UX-17  deleting a template did not say what would need another template, and a refusal was lost;
 * UX-18  a system template showed its internal key, and the character count was about 2:1 contrast;
 * UX-19  "you write them in braces" (braces are orthodontic in a dental clinic);
 * UX-29  after saving one template, reloading or closing the tab asked "Leave site?";
 * UX-36  the "Admin only" switch hid its visible label behind a different aria-label.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    permissions: {},
    menuItems: [],
    isAdmin: true,
    roleId: 'admin',
    roleName: 'Administrator',
    isLoading: false,
    error: null,
    hasPermission: () => true,
    canAccess: () => true,
    refetch: async () => {},
  }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))

import { toast } from 'sonner'
import SmsTemplatesPage from '@/features/crm/pages/sms-templates'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const template = (
  id: string,
  name: string,
  key: string | null,
  messageTemplate: string,
  over: Record<string, unknown> = {}
) => ({
  id,
  name,
  key,
  messageTemplate,
  isActive: true,
  adminOnly: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  ...over,
})

const OWN = template(
  't-own',
  'Holiday greeting',
  null,
  'Happy holidays {firstName}, from {clinicName}!'
)
const SYSTEM = template(
  't-sched',
  'Appointment — Scheduled/Updated',
  'appointment:scheduled',
  'Dear {patientName}, your appointment has been scheduled for {date} at {time}.'
)

function serve(rows: Array<ReturnType<typeof template>>) {
  vi.mocked(api.get).mockImplementation((async (url: string) =>
    url === '/api/reminder-templates'
      ? { success: true, data: rows }
      : { success: false, error: `unexpected GET ${url}` }) as never)
}

beforeEach(() => {
  serve([OWN, SYSTEM])
  vi.mocked(api.patch).mockResolvedValue({ success: true, data: {} } as never)
  vi.mocked(api.post).mockResolvedValue({ success: true, data: {} } as never)
  vi.mocked(api.delete).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

async function card(name: string): Promise<HTMLElement> {
  return (await screen.findByText(name)).closest('.rounded-xl') as HTMLElement
}

async function openEditor(name: string): Promise<HTMLElement> {
  renderWithRouter(<SmsTemplatesPage />)
  fireEvent.click(within(await card(name)).getByRole('button', { name: 'Edit' }))
  return screen.findByRole('dialog')
}

describe('a failed load (UX-6)', () => {
  it('says the templates did not load and offers to try again — not an empty library', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: false, error: 'boom' } as never)
    renderWithRouter(<SmsTemplatesPage />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not load the templates.')
    // Nothing that invites creating what may already be there.
    expect(screen.queryByText('No templates yet')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Create first template/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Suggested templates')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Add template/ })).not.toBeInTheDocument()
  })

  it('Try again reads the templates again and shows them', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ success: false, error: 'boom' } as never)
    renderWithRouter(<SmsTemplatesPage />)
    const alert = await screen.findByRole('alert')

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Holiday greeting')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  it('a refresh that fails after a save keeps the list but warns that it may be out of date', async () => {
    renderWithRouter(<SmsTemplatesPage />)
    fireEvent.click(within(await card('Holiday greeting')).getByRole('button', { name: 'Edit' }))
    const dialog = await screen.findByRole('dialog')
    vi.mocked(api.get).mockResolvedValue({ success: false, error: 'boom' } as never)
    fireEvent.change(within(dialog).getByLabelText('Template name'), {
      target: { value: 'Holiday hello' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not refresh the templates, so the list below may be out of date.'
    )
    expect(screen.getByText('Holiday greeting')).toBeInTheDocument()
  })
})

describe('deleting a template (UX-17)', () => {
  async function pressDelete() {
    renderWithRouter(<SmsTemplatesPage />)
    fireEvent.click(within(await card('Holiday greeting')).getByRole('button', { name: 'Delete' }))
    return screen.findByRole('dialog')
  }

  it('says what will need another template', async () => {
    const dialog = await pressDelete()
    expect(dialog).toHaveTextContent(
      'Reminder stages and messages that use this template will need another template.'
    )
    expect(dialog).not.toHaveTextContent(
      'Patient-specific reminders using this template will not be affected'
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/api/reminder-templates/t-own'))
  })

  it("shows the server's reason, in the dialog and in a message, when the delete is refused", async () => {
    const said =
      'A reminder stage uses this template. Choose another template for that stage first.'
    vi.mocked(api.delete).mockResolvedValue({ success: false, error: said } as never)
    const dialog = await pressDelete()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(said))
    // The dialog stays open and carries the reason; the template is still listed.
    expect(await within(screen.getByRole('dialog')).findByText(said)).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
    // The template is still listed (its card, and the question's "You are about to delete: …").
    expect(screen.getAllByText('Holiday greeting')).toHaveLength(2)
    expect(api.get).toHaveBeenCalledTimes(1)
  })
})

describe('the template cards (UX-18)', () => {
  it('a system template is badged "System", not with its internal key', async () => {
    renderWithRouter(<SmsTemplatesPage />)
    const system = await card('Appointment — Scheduled/Updated')

    const badge = within(system).getByText('System')
    expect(badge).toHaveAttribute('title', 'Sent automatically by the system')
    expect(system).not.toHaveTextContent('appointment:scheduled')
    // A template of the clinic's own has no such badge.
    expect(within(await card('Holiday greeting')).queryByText('System')).not.toBeInTheDocument()
  })

  it('the character count is readable text, not 10 px at half strength', async () => {
    renderWithRouter(<SmsTemplatesPage />)
    const own = await card('Holiday greeting')

    const count = within(own).getByText(`${OWN.messageTemplate.length} chars`)
    expect(count).toHaveClass('text-xs', 'text-muted-foreground')
    expect(count.className).not.toMatch(/text-\[10px\]|muted-foreground\/50/)
  })
})

describe('plain words (UX-19)', () => {
  it('the header and the editor never say "braces"', async () => {
    renderWithRouter(<SmsTemplatesPage />)
    await card('Holiday greeting')
    const header = screen.getByRole('heading', { name: 'SMS Templates' })
      .parentElement as HTMLElement
    expect(header).not.toHaveTextContent(/brace/i)

    fireEvent.click(within(await card('Holiday greeting')).getByRole('button', { name: 'Edit' }))
    expect(await screen.findByRole('dialog')).not.toHaveTextContent(/brace/i)
  })

  it('a detail the message cannot fill is "typed out as it is" for the patient', async () => {
    const dialog = await openEditor('Appointment — Scheduled/Updated')
    fireEvent.change(within(dialog).getByLabelText('Message'), {
      target: { value: 'Dear {patientName}, you see {doctor} on {date}' },
    })

    const notice = within(dialog).getByRole('status')
    expect(notice).toHaveTextContent(
      'This message cannot fill {doctor}: the patient would see it typed out as it is.'
    )
    expect(notice).not.toHaveTextContent(/brace/i)
  })
})

// UX-29: the guard compared the form with `editing`, a stale copy after a save, and nothing cleared
// the form — and the portal hook listens for `beforeunload` for the whole life of the page.
describe('the "Leave site?" prompt (UX-29)', () => {
  /** True when the browser would ask "Leave site?" now. */
  function wouldAskToLeave(): boolean {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('asks while a change is being made, and not once it is saved', async () => {
    const dialog = await openEditor('Holiday greeting')
    expect(wouldAskToLeave()).toBe(false)

    fireEvent.change(within(dialog).getByLabelText('Message'), {
      target: { value: 'Happy holidays {firstName}!' },
    })
    expect(wouldAskToLeave()).toBe(true)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Template updated'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    expect(wouldAskToLeave()).toBe(false)
  })

  it('does not ask after a new template is created', async () => {
    renderWithRouter(<SmsTemplatesPage />)
    fireEvent.click(await screen.findByRole('button', { name: /New template/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Template name'), {
      target: { value: 'Opening hours' },
    })
    fireEvent.change(within(dialog).getByLabelText('Message'), {
      target: { value: 'We open at 8 {firstName}.' },
    })
    expect(wouldAskToLeave()).toBe(true)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Template created'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    expect(wouldAskToLeave()).toBe(false)
  })

  it('does not ask after the changes are discarded', async () => {
    const dialog = await openEditor('Holiday greeting')
    fireEvent.change(within(dialog).getByLabelText('Message'), { target: { value: 'Changed' } })
    expect(wouldAskToLeave()).toBe(true)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    expect(wouldAskToLeave()).toBe(false)
  })
})

describe('the Admin only switch (UX-36)', () => {
  it('is named by its visible label, and the explanation is linked to it', async () => {
    const dialog = await openEditor('Holiday greeting')

    const toggle = within(dialog).getByRole('switch', { name: 'Admin only' })
    expect(toggle).not.toHaveAttribute('aria-label')
    const hint = toggle.getAttribute('aria-describedby')
    expect(hint).toBeTruthy()
    expect(document.getElementById(hint as string)).toHaveTextContent(
      'Hides this template from every other role'
    )
  })
})
