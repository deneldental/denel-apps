import logoGold from '@denel/assets/logo-gold.png'
import { useState } from 'react'
import { useBranding } from '@/lib/branding-context'

/**
 * The clinic's wide logo on a DARK surface — the sign-in panel and the kiosk cards are navy.
 *
 * It shows the logo the admin uploaded for dark backgrounds, else the built-in gold one. It reads
 * no other logo, on purpose: the wide logo uploaded for the light sidebar and the square icon are
 * made for white, and on navy their lettering all but disappears. An uploaded image that fails to
 * load falls back to the gold one too, so the slot never shows a broken image.
 */
export function BrandLogoOnDark({ className }: { className?: string }) {
  const branding = useBranding()
  const uploaded = branding.logoHorizontalDarkUrl || null
  // The address that failed, so a newly uploaded logo (a new address) gets its own try.
  const [failed, setFailed] = useState<string | null>(null)
  const src = uploaded && uploaded !== failed ? uploaded : logoGold

  return (
    <img
      src={src}
      alt={branding.name}
      className={className}
      onError={() => {
        if (uploaded) setFailed(uploaded)
      }}
    />
  )
}
