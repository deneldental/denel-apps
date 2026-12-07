/**
 * What a petty-cash row that is not confirmed yet offers in place of Confirm (P2-288, the owner's decision of
 * 2026-12-07: only an administrator confirms an expense above the limit).
 *
 *   'confirm'       — the Confirm button.
 *   'administrator' — the words "An administrator confirms": the expense is above the limit and the viewer is
 *                     not an administrator.
 *   'none'          — nothing: the viewer may not update expenses (the permission the confirm route asks), or
 *                     the limit is not known yet (the box-balance read is loading or failed), so a
 *                     non-administrator is offered nothing rather than a button the server may refuse.
 *
 * "Above" is the server's boundary (`pettyApprovalLimit`, `routes/petty-cash.ts`) and the "Over limit"
 * badge's: an amount AT the limit is within it. The server's rule is the authority; this only decides what
 * the row offers.
 */
export type ConfirmOffer = 'confirm' | 'administrator' | 'none'

export function confirmOffer(input: {
  isAdmin: boolean
  canUpdate: boolean
  /** Pesewas. */
  amount: number
  /** Pesewas, or null while the limit is not known. */
  approvalLimit: number | null
}): ConfirmOffer {
  if (!input.canUpdate) return 'none'
  if (input.isAdmin) return 'confirm'
  if (input.approvalLimit === null) return 'none'
  return input.amount > input.approvalLimit ? 'administrator' : 'confirm'
}
