import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select'
import { useInsuranceEnabled } from '@/shared/hooks/use-insurance-enabled'
import { type PaymentMethodLookup, usePaymentMethods } from '@/shared/hooks/use-payment-methods'

export type { PaymentMethodLookup }

/**
 * A method's lookup `name` the way the server reads one (`payOutMethodSlug`, backend): capitals, spaces
 * and hyphens do not tell two spellings apart, so `Wallet Credit` and `wallet_credit` are one method.
 */
function methodSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_')
}

/** The methods that are not a way for money to LEAVE the clinic: patient credit, and what an insurer owes. */
const NOT_PAY_OUT_METHODS = new Set(['wallet', 'wallet_credit', 'insurance'])

interface PaymentMethodSelectProps {
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  /**
   * Lookup method `name`s to hide from this particular picker — e.g. a wallet
   * top-up can't be funded from the wallet itself, so it excludes `wallet`
   * even though that's an active, admin-configured method everywhere else.
   */
  excludeMethods?: string[]
  /**
   * What the picker is for. `'cash_methods'` is for every screen where money LEAVES the clinic (an
   * expense, a bill, a refund, a specialist's payout, a lab bill paid out of the till): only cash,
   * card, mobile money and bank transfer can pay out, so Wallet credit and Insurance are never offered
   * there, whatever the Insurance switch says. Leave it out where money ARRIVES (Receive Payment and
   * Confirm estimate use Wallet credit; the daily report's till balances count money received, so they
   * follow the switch and leave `wallet` out with `excludeMethods`).
   */
  purpose?: 'cash_methods'
  id?: string
  className?: string
  placeholder?: string
}

/**
 * Shared payment-method dropdown fed entirely by the configurable lookup
 * (`usePaymentMethods()` → "Settings → Finance & Billing → Payment Methods").
 * Presentational + hook-driven only — no submit logic, no default-selection.
 *
 * Items are the active lookup rows (`value = name`, label =
 * `displayName || name`) — including "Wallet credit" and "Insurance" when an
 * admin has added those rows (seeded by migration 0213). There is
 * deliberately no synthetic fallback here: this used to append hardcoded
 * "Insurance" / "Wallet credit" items whenever the lookup had none, which
 * meant an admin could never rename or deactivate them. If a clinic removes
 * those rows, the corresponding payment option simply stops being offered —
 * same as removing any other method.
 *
 * Two things take rows out of the list. While Insurance is switched off at the
 * clinic (Settings → Module Visibility; it is off until the clinic uses it) the
 * method named `insurance` is not offered anywhere, failing closed until the
 * switch has been read. And `purpose="cash_methods"` drops Wallet credit and
 * Insurance for a screen that pays money out, whatever the switch says; such a
 * picker never asks the switch.
 *
 * While the lookup is loading, a disabled trigger shows the placeholder.
 */
export function PaymentMethodSelect({
  value,
  onValueChange,
  disabled,
  excludeMethods,
  purpose,
  id,
  className,
  placeholder = 'Select payment method',
}: PaymentMethodSelectProps) {
  const { methods, isLoading } = usePaymentMethods()
  // A pay-out picker never lists Insurance, so it does not wait on (or ask for) the switch.
  const insuranceOn = useInsuranceEnabled(purpose !== 'cash_methods')

  if (isLoading) {
    return (
      <Select value="" disabled>
        <SelectTrigger id={id} className={className}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
      </Select>
    )
  }

  const active = methods.filter((m) => {
    if (!m.isActive || excludeMethods?.includes(m.name)) return false
    const slug = methodSlug(m.name)
    if (purpose === 'cash_methods') return !NOT_PAY_OUT_METHODS.has(slug)
    return slug !== 'insurance' || insuranceOn
  })

  return (
    <Select value={value} onValueChange={onValueChange} disabled={disabled}>
      <SelectTrigger id={id} className={className}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {active.map((m) => (
          <SelectItem key={m.id} value={m.name}>
            {m.displayName || m.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
