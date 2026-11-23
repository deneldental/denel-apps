/**
 * The one rule for a commission rate written on an invoice line or a plan line (batch B2, 3-13).
 *
 * A rate is a percentage of the line, so it runs from 0 (no commission) to 100. The invoice-line and
 * payment-plan routes accepted any number, and the commission engine paid what the line said — 150
 * booked DR 5110 / CR 2100 for one and a half times the line. The other entry points (a service's
 * doctors, Add / Edit specialist) already refuse it; this is the schema both routes share.
 *
 * Numeric text ("40") is read as a number, as both routes have always done; text that is not a number
 * is refused with the rest.
 */
import { z } from 'zod'

/** What a person is told when a rate is outside 0–100 (or is not a number). */
export const COMMISSION_RATE_MESSAGE = 'Commission must be between 0 and 100 percent.'

export const commissionRateSchema = z.coerce
  .number({ error: COMMISSION_RATE_MESSAGE })
  .min(0, COMMISSION_RATE_MESSAGE)
  .max(100, COMMISSION_RATE_MESSAGE)
