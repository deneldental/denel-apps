import { useBranding } from '@/lib/branding-context'

/**
 * The clinic's name as every patient text says it: the Short name from Clinic Info, else the full
 * name, else the built-in one. The welcome, reminder, lab and plan texts say this; a text composed on
 * a portal screen (a recall, a birthday, a follow-up, a holiday message) must say the same — the long
 * name stays on receipts and PDFs.
 */
export function clinicSmsName(branding: {
  name?: string | null
  shortName?: string | null
}): string {
  return branding.shortName || branding.name || 'Denel Dental'
}

export function useClinicSmsName(): string {
  return clinicSmsName(useBranding())
}
