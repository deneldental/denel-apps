import { api } from '@/lib/api-client'

export type BrandingConfig = {
  name: string
  shortName: string
  logoUrl: string | null
  faviconUrl: string | null
  logoIconUrl: string | null
  /** Wide logo for light backgrounds — the sidebar. */
  logoHorizontalUrl: string | null
  /** Wide logo for dark backgrounds — the sign-in panel and the kiosk. Empty = the built-in gold logo. */
  logoHorizontalDarkUrl: string | null
  portalLoginImageUrl: string | null
  /** Login panel photos in order; the panel cross-fades through them. */
  portalLoginImageUrls: string[]
  portalLoginImagePosition: string
  pwaLoginImageUrl: string | null
  pwaLoginImagePosition: string
  accentColor: string
  /** Legacy: the sender name is set on the Hubtel page now; no screen reads this. */
  smsSenderId: string
  emailFromName: string
  emailFromAddress: string
  phones: string[]
  email: string | null
  address: string | null
  website: string | null
  copyrightHolder: string
  themeColor: string
  social: {
    facebook?: string
    instagram?: string
    tiktok?: string
    youtube?: string
    linkedin?: string
    snapchat?: string
  }
}

/**
 * The branding a signed-out visitor may read: the clinic's name, logos, login
 * photos, colours and public contact details. Pages that render before anyone
 * has signed in (the sign-in screens, the public confirmation and X-ray links)
 * ask only for this, so they never make a request that is refused with a 401.
 */
export const getPublicBranding = () => api.get<BrandingConfig>('/api/integrations/branding/public')

/**
 * The full branding config, for signed-in callers (the app shell, the branding
 * form, invoice printing). It is session-guarded: a caller whose session has
 * just ended gets the public subset instead of an error, and
 * `suppressSessionExpired` keeps that 401 from firing the global
 * session-expired handler.
 */
export async function getBranding() {
  const full = await api.get<BrandingConfig>('/api/integrations/branding', {
    suppressSessionExpired: true,
  })
  if (full.success) return full
  return api.get<BrandingConfig>('/api/integrations/branding/public')
}

export const saveBranding = (payload: Partial<BrandingConfig>) =>
  api.put('/api/integrations/branding', payload)

export type BrandingUploadKind =
  | 'logo'
  | 'favicon'
  | 'logo-icon'
  | 'logo-horizontal'
  | 'logo-horizontal-dark'
  | 'portal-login-image'
  | 'pwa-login-image'

/** Multipart upload of a branding asset. Returns the public URL on success. */
export async function uploadBrandingFile(file: File, kind: BrandingUploadKind) {
  const fd = new FormData()
  fd.append('file', file)
  fd.append('kind', kind)
  return api.post<{ url: string; kind: BrandingUploadKind }>(
    '/api/integrations/branding/logo',
    fd,
    {}
  )
}
