// Branding context — fetched once on app mount, cached, and exposed via the
// `useBranding()` hook. The default value seeds from env vars so the very
// first render before the API call resolves matches today's behavior; once
// the fetch returns, all consumers re-render with the live values.
//
// Backend single source of truth lives at GET /api/integrations/branding,
// which itself layers integration_branding KV → clinic_info KV → env →
// literal default.
//
// Two layers, because the provider mounts on every route — the sign-in page
// and the public confirmation / X-ray links included — and a signed-out visitor
// may read only the public subset (GET /api/integrations/branding/public):
//   - BrandingProvider (app root) asks ONLY for the public subset;
//   - SignedInBrandingProvider (the signed-in shell) asks for the full config
//     and merges it over whatever the layer above holds. The sidebar's
//     `shortName`, for one, is not in the public subset.

import { createContext, type ReactNode, useContext, useEffect } from 'react'
import { type BrandingConfig, getBranding, getPublicBranding } from '@/lib/actions/branding'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'

const DEFAULT_BRANDING: BrandingConfig = {
  name: import.meta.env.VITE_CLINIC_NAME || 'Denel Dental Clinic',
  shortName: 'Denel Dental',
  logoUrl: null,
  faviconUrl: null,
  logoIconUrl: null,
  logoHorizontalUrl: null,
  logoHorizontalDarkUrl: null,
  portalLoginImageUrl: null,
  portalLoginImageUrls: [],
  portalLoginImagePosition: 'center center',
  pwaLoginImageUrl: null,
  pwaLoginImagePosition: 'center center',
  accentColor: '#B8873A',
  smsSenderId: 'Denel',
  emailFromName: 'Denel Dental',
  emailFromAddress: 'info@deneldental.com',
  phones: import.meta.env.VITE_CLINIC_PHONE ? [import.meta.env.VITE_CLINIC_PHONE] : [],
  email: null,
  address: import.meta.env.VITE_CLINIC_ADDRESS || null,
  website: null,
  copyrightHolder: import.meta.env.VITE_CLINIC_NAME || 'Denel Dental Clinic',
  themeColor: '#24296a',
  social: {},
}

const BrandingContext = createContext<BrandingConfig>(DEFAULT_BRANDING)

export function BrandingProvider({ children }: { children: ReactNode }) {
  const brandingQuery = useApiQuery(queryKeys.settings.brandingPublic(), getPublicBranding, {
    // Branding is effectively static reference data — avoid refetch storms
    // while still eventually picking up a change made in Settings.
    staleTime: 5 * 60_000,
  })
  // Merge rather than replace: the public subset omits fields like shortName
  // and smsSenderId that the rest of the app reads.
  const branding = brandingQuery.data
    ? { ...DEFAULT_BRANDING, ...brandingQuery.data }
    : DEFAULT_BRANDING

  useEffect(() => {
    if (brandingQuery.error) {
      console.warn('[BrandingProvider] Failed to fetch branding:', brandingQuery.error)
    }
  }, [brandingQuery.error])

  return <BrandingContext.Provider value={branding}>{children}</BrandingContext.Provider>
}

/**
 * Wraps the signed-in shell: asks for the FULL branding config (session-guarded)
 * and lays it over the public one from `BrandingProvider`, so a signed-in page
 * sees everything — the sidebar's short name, the clinic's website and social
 * links — while a signed-out page never makes that request.
 */
export function SignedInBrandingProvider({ children }: { children: ReactNode }) {
  const base = useBranding()
  const fullQuery = useApiQuery(queryKeys.settings.branding(), () => getBranding(), {
    staleTime: 5 * 60_000,
  })
  const branding = fullQuery.data ? { ...base, ...fullQuery.data } : base

  useEffect(() => {
    if (fullQuery.error) {
      console.warn('[SignedInBrandingProvider] Failed to fetch branding:', fullQuery.error)
    }
  }, [fullQuery.error])

  return <BrandingContext.Provider value={branding}>{children}</BrandingContext.Provider>
}

/** Read the live branding config. Falls back to env-derived defaults until the
 * initial fetch resolves. Components that just need clinic name should call
 * this hook instead of reading `import.meta.env.VITE_CLINIC_NAME` directly. */
export function useBranding(): BrandingConfig {
  return useContext(BrandingContext)
}
