import { type ApiResponse, api } from '@/lib/api-client'

/** What a person reads when the server stored nothing it can name: a Signed row must never hold an empty link. */
export const SCAN_NOT_STORED_MESSAGE = 'The scan could not be stored. Try again.'

/** The first step of an upload, as the dialog reads it: the address of the stored scan, or why there is none. */
export type StoredConsentScan =
  | { success: true; url: string }
  | (ApiResponse<unknown> & { success: false })

/**
 * Step one of uploading a signed consent form: the server checks the scan (a PDF of two pages) and stores
 * it, and answers `{ success: true, url }`, the stored file's address at the TOP LEVEL of its body. The
 * client hands a body back as it came, so the address is not under `data`. This is the one place that
 * knows that shape. An answer that says success but names no file is a failure here: the caller would
 * otherwise record the patient as Signed with an empty link (P2-199).
 */
export async function storeConsentScan(
  file: File,
  patientName: string
): Promise<StoredConsentScan> {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('patientName', patientName)

  const res = await api.post<unknown>('/api/ortho-consent/process', formData)
  if (!res.success) return { ...res, success: false }

  const url = (res as ApiResponse<unknown> & { url?: unknown }).url
  if (typeof url !== 'string' || url.trim() === '') {
    return { success: false, error: SCAN_NOT_STORED_MESSAGE }
  }
  return { success: true, url }
}

/**
 * Get all ortho consent forms
 */
export async function getOrthoConsentForms(searchTerm?: string) {
  return api.get<any[]>(`/api/ortho-consent${searchTerm ? `?searchTerm=${searchTerm}` : ''}`)
}

/**
 * Upload consent form for a patient
 */
export async function uploadConsentForm(data: {
  patientId: string
  consentFormUrl: string
  notes?: string
}) {
  const res = await api.post<any>('/api/ortho-consent', data)
  return res
}

/**
 * Delete consent form
 */
export async function deleteConsentForm(patientId: string) {
  const res = await api.patch<any>(`/api/ortho-consent/${patientId}/delete`, {})
  return res
}
