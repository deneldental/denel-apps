export interface XrayType {
  id: string
  name: string
  displayName: string
  description: string | null
  active: boolean
}

/**
 * What `POST /api/xrays` answers beside the saved record (`charge`): the charge made for the X-ray, or why
 * none was made. Amounts are pesewas. The answer carries `null` instead when the charge itself failed.
 */
export interface XrayCharge {
  charged: boolean
  /** 'invoice' for a registered patient, 'direct' for an X-ray from another clinic (a counter receipt). */
  kind: 'invoice' | 'direct' | 'skipped'
  invoiceId?: string
  invoiceNumber?: string
  journalPosted?: boolean
  amount?: number
  reason?: 'skipped' | 'zero_amount' | 'no_price' | 'no_revenue_account' | 'closed_period'
}

export interface XrayRecord {
  id: string
  patientId: string
  xrayTypeId: string | null
  origin: 'internal' | 'external'
  toothNumber: number | null
  imageUrl: string
  thumbnailUrl: string | null
  capturedAt: string | null
  externalClinicName: string | null
  externalCapturedDate: string | null
  uploadedById: string | null
  uploadedAt: string
  notes: string | null
  type?: XrayType | null
}

export interface XrayShareLink {
  id: string
  linkToken: string
  accessCode: string
  xrayRecordIds: string[]
  patientId: string
  recipientName: string
  recipientContact: string | null
  createdById: string | null
  createdAt: string
  expiresAt: string
  revokedAt: string | null
  accessCount: number
  verifiedAt: string | null
}

export interface ShareCreateResponse {
  id: string
  shareUrl: string
  accessCode: string
  expiresAt: string
  preformattedMessage: string
}
