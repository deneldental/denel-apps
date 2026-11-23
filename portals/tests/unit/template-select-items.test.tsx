/**
 * Template pickers: why a template is not offered must be readable and reachable (Fix batch F1,
 * UX-5).
 *
 * A template whose text needs a detail the message cannot fill is listed but cannot be chosen. Its
 * reason sat inside the disabled option, dimmed with it to about 2:1 contrast, and Radix skips
 * disabled options in arrow-key and type-ahead navigation — so a keyboard or screen-reader user heard
 * only the usable templates and was never told why, say, "Appointment — Confirmation link" is
 * missing. The reason is now at full strength inside the option, and a note under every picker names
 * the templates that are not offered.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  TemplateSelectItems,
  UnavailableTemplatesNote,
} from '@/shared/components/template-select-items'
import { Select, SelectContent, SelectTrigger, SelectValue } from '@/shared/components/ui/select'
import { installRadixPolyfills } from './_service-lines-kit'

beforeAll(installRadixPolyfills)

const GREETING = { id: 't-greeting', name: 'Holiday greeting', messageTemplate: 'Hi {firstName}' }
const LINK = {
  id: 't-link',
  name: 'Appointment — Confirmation link',
  messageTemplate: 'Confirm here: {url}',
}
const PAID = { id: 't-paid', name: 'Payment — Confirmation', messageTemplate: 'We got {amount}' }
const canFill = (text: string) => !/\{(url|amount)\}/.test(text)

describe('UnavailableTemplatesNote', () => {
  it('names the templates that are not offered, and why, so it can be read without opening the picker', () => {
    render(
      <UnavailableTemplatesNote id="note" templates={[GREETING, LINK, PAID]} canFill={canFill} />
    )
    const note = screen.getByText(/Not offered:/)
    expect(note).toBeVisible()
    expect(note).toHaveTextContent(
      "Not offered: “Appointment — Confirmation link” and “Payment — Confirmation” — they need details this message can't fill."
    )
  })

  it('speaks of one template in the singular', () => {
    render(<UnavailableTemplatesNote id="note" templates={[GREETING, LINK]} canFill={canFill} />)
    expect(screen.getByText(/Not offered:/)).toHaveTextContent(
      "Not offered: “Appointment — Confirmation link” — it needs details this message can't fill."
    )
  })

  it('lists three or more with commas and "and"', () => {
    const third = { id: 't-3', name: 'Plan — Created', messageTemplate: 'Plan {amount}' }
    render(<UnavailableTemplatesNote id="note" templates={[LINK, PAID, third]} canFill={canFill} />)
    expect(screen.getByText(/Not offered:/)).toHaveTextContent(
      "Not offered: “Appointment — Confirmation link”, “Payment — Confirmation” and “Plan — Created” — they need details this message can't fill."
    )
  })

  it('shows nothing when every template can be offered', () => {
    render(<UnavailableTemplatesNote id="note" templates={[GREETING]} canFill={canFill} />)
    expect(screen.queryByText(/Not offered/)).not.toBeInTheDocument()
    expect(document.getElementById('note')).toBeEmptyDOMElement()
  })

  it('has the id a picker points to with aria-describedby', () => {
    render(<UnavailableTemplatesNote id="picker-note" templates={[LINK]} canFill={canFill} />)
    expect(screen.getByText(/Not offered:/)).toHaveAttribute('id', 'picker-note')
  })
})

describe('TemplateSelectItems', () => {
  function openPicker() {
    render(
      <Select>
        <SelectTrigger aria-label="Template">
          <SelectValue placeholder="Choose…" />
        </SelectTrigger>
        <SelectContent>
          <TemplateSelectItems
            templates={[GREETING, LINK]}
            canFill={canFill}
            reason="needs details a reminder can't fill"
          />
        </SelectContent>
      </Select>
    )
    fireEvent.click(screen.getByRole('combobox', { name: 'Template' }))
  }

  it('an unavailable template is listed, disabled, with its reason', async () => {
    openPicker()
    const link = await screen.findByRole('option', { name: /Confirmation link/ })
    expect(link).toHaveAttribute('aria-disabled', 'true')
    expect(link).toHaveTextContent("needs details a reminder can't fill")
    expect(screen.getByRole('option', { name: /Holiday greeting/ })).not.toHaveAttribute(
      'aria-disabled',
      'true'
    )
  })

  it('the reason keeps full strength: only the name is dimmed with the disabled option', async () => {
    openPicker()
    const link = await screen.findByRole('option', { name: /Confirmation link/ })
    // The option itself is no longer dimmed to 50 percent (that dimmed the reason to about 2:1)…
    expect(link).toHaveClass('data-[disabled]:opacity-100')
    expect(link).not.toHaveClass('data-[disabled]:opacity-50')
    // …the name is, so the option still looks unavailable…
    const name = within(link).getByText('Appointment — Confirmation link')
    expect(name).toHaveClass('group-data-[disabled]:opacity-50')
    // …and the reason is not.
    const reason = within(link).getByText(/needs details a reminder can't fill/)
    expect(reason.className).not.toMatch(/opacity/)
    expect(reason).toHaveClass('text-muted-foreground')
  })
})
