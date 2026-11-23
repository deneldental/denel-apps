/**
 * The CRM SMS composer sheet (final review R3a-01, R3a-06, R2-1).
 *
 * - It sends for itself, through `POST /api/sms/send`: to the audience it built, or to the patient
 *   the page named (`to`). It calls `onSend` only once the server accepted the text.
 * - A sheet that is closed must not look "changed": it kept the last text typed in it while the page
 *   dropped its default, so the browser asked "Leave site?" on a page with nothing open.
 * - The toast says what the server did: patients it left out, or that nothing was sent.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
vi.mock('@/lib/actions/sms', () => ({ sendSMS: vi.fn() }))
vi.mock('@/lib/actions/crm', () => ({
  getAdTemplates: vi.fn(async () => ({ success: true, data: [] })),
  resolveAudience: vi.fn(),
}))
const audience = vi.hoisted(() => ({
  list: [
    { patientId: 'p1', patientName: 'Ama Mensah', phone: '0240000001' },
    { patientId: 'p2', patientName: 'Kofi Boateng', phone: '0240000002' },
  ],
}))
vi.mock('@/features/crm/components/audience-builder-panel', async () => {
  const { useEffect } = await import('react')
  return {
    AudienceBuilderPanel: ({
      onResolved,
    }: {
      onResolved: (r: Array<{ patientId: string; patientName: string; phone: string }>) => void
    }) => {
      useEffect(() => {
        onResolved(audience.list)
      }, [onResolved])
      return null
    },
  }
})

import { toast } from 'sonner'
import { SmsComposerSheet } from '@/features/crm/components/sms-composer-sheet'
import { sendSMS } from '@/lib/actions/sms'
import { installRadixPolyfills } from './_service-lines-kit'

beforeAll(installRadixPolyfills)
beforeEach(() => {
  vi.mocked(sendSMS).mockResolvedValue({
    success: true,
    accepted: 1,
    skippedDoNotContact: 0,
  } as never)
})
afterEach(() => vi.resetAllMocks())

type Props = Partial<React.ComponentProps<typeof SmsComposerSheet>>

function Harness(props: Props) {
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SmsComposerSheet
        open
        onOpenChange={() => undefined}
        recipientLabel="Ama Mensah"
        defaultMessage="Hello Ama"
        onSend={() => undefined}
        {...props}
      />
    </QueryClientProvider>
  )
}

const press = () => fireEvent.click(screen.getByRole('button', { name: 'Send SMS' }))

describe('a closed sheet is not "changed" (R3a-06)', () => {
  /** Does the page ask the browser "Leave site?" right now? */
  function leaveSiteAsked(): boolean {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('control: an open sheet whose text was edited asks before the page is left', () => {
    render(<Harness />)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Something else' } })

    expect(leaveSiteAsked()).toBe(true)
  })

  it('once the sheet closes (the page drops the default) it asks nothing', () => {
    const view = render(<Harness />)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Something else' } })

    view.rerender(<Harness open={false} defaultMessage="" recipientLabel="" />)

    expect(leaveSiteAsked()).toBe(false)
  })

  it('reopened, it shows the default again, not the text that was abandoned', () => {
    const view = render(<Harness />)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Something else' } })
    view.rerender(<Harness open={false} defaultMessage="" recipientLabel="" />)

    view.rerender(<Harness />)

    expect(screen.getByLabelText('Message')).toHaveValue('Hello Ama')
  })
})

describe('without an audience builder it sends to the patient the page named', () => {
  it('one recipient, that number, through /api/sms/send; onSend only after the server accepted', async () => {
    const onSend = vi.fn()
    render(
      <Harness
        onSend={onSend}
        to={[{ phone: ' 0240000001 ', patientId: 'p1', patientName: 'Ama Mensah' }]}
      />
    )

    press()

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(sendSMS).toHaveBeenCalledWith(
      [{ phone: '0240000001', message: 'Hello Ama', patientId: 'p1', patientName: 'Ama Mensah' }],
      undefined,
      'bulk'
    )
    expect(toast.success).toHaveBeenCalledWith('SMS queued to Ama Mensah')
  })

  it('nobody named, or nobody with a number: says so and sends nothing', async () => {
    const onSend = vi.fn()
    const view = render(<Harness onSend={onSend} />)
    press()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('This patient has no phone number.')
    )

    view.rerender(<Harness onSend={onSend} to={[{ phone: '  ', patientId: 'p1' }]} />)
    press()

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2))
    expect(sendSMS).not.toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('a refusal shows the server’s sentence and tells the page nothing was sent', async () => {
    vi.mocked(sendSMS).mockResolvedValue({ success: false, error: 'Hubtel API error' } as never)
    const onSend = vi.fn()
    render(<Harness onSend={onSend} to={[{ phone: '0240000001', patientId: 'p1' }]} />)

    press()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Hubtel API error'))
    expect(onSend).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })
})

describe('the toast says what the server did (R2-1)', () => {
  it('audience: patients left out because they asked not to be contacted are named, and counted', async () => {
    vi.mocked(sendSMS).mockResolvedValue({
      success: true,
      accepted: 1,
      skippedDoNotContact: 1,
    } as never)
    const onSend = vi.fn()
    render(<Harness audienceBuilder onSend={onSend} />)

    await waitFor(() => expect(screen.getByText('Select Recipients (2/2)')).toBeInTheDocument())
    press()

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Queued for 1 patient; 1 left out because they asked not to be contacted or are archived.'
      )
    )
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('audience: everyone left out — "Nothing was sent", and the page is not told it was', async () => {
    vi.mocked(sendSMS).mockResolvedValue({
      success: true,
      status: 'skipped',
      accepted: 0,
      skippedDoNotContact: 2,
      message: 'Nothing was sent: every patient in this batch has opted out of messages',
    } as never)
    const onSend = vi.fn()
    render(<Harness audienceBuilder onSend={onSend} />)

    await waitFor(() => expect(screen.getByText('Select Recipients (2/2)')).toBeInTheDocument())
    press()

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Nothing was sent: every patient in this batch has opted out of messages'
      )
    )
    expect(onSend).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('audience, nobody left out: the usual sentence', async () => {
    vi.mocked(sendSMS).mockResolvedValue({
      success: true,
      accepted: 2,
      skippedDoNotContact: 0,
    } as never)
    render(<Harness audienceBuilder />)

    await waitFor(() => expect(screen.getByText('Select Recipients (2/2)')).toBeInTheDocument())
    press()

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('SMS queued to 2 patients'))
  })
})
