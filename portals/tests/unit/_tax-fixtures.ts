/**
 * The figures the SERVER bills tax at, for the portal tests that preview a payment for services.
 *
 * A payment for services is an invoice on the server, and the invoice's line total INCLUDES the line's
 * tax (`computeLine`: the line after its surcharge and discount, times the service's rate, rounded to
 * the pesewa PER LINE; the invoice total is the sum of its lines). The payment has to equal that total
 * exactly, so the portal previews the same figure, and these tests pin that it does.
 *
 * This is one half of a pair: `backend/tests/integration/visit-invoice.test.ts` pins the same lines to
 * the same figures. If one of them changes there, change it HERE (once: the portal tests that need these
 * figures import them from this module, they do not keep copies): the two tests are meant to agree.
 * Every amount is in pesewas.
 */
export const SERVER_TAX = {
  /** 150.00 + a 10% surcharge − a 5.00 discount, tax exempt. */
  exempt: { base: 15000, surchargePct: 10, discountCedis: 5, total: 16000 },
  /** 100.00 of a service taxed at 15%. */
  vat: { base: 10000, ratePct: 15, tax: 1500, total: 11500 },
  /** 100.00 of a standard-rated service: the blended levy rate (NHIL 2.5 + GETFund 2.5 + VAT 15 on the levy-inclusive base). */
  standard: { base: 10000, ratePct: 20.75, tax: 2075, total: 12075 },
} as const
