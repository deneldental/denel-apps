/**
 * The words and the "is there anything unsaved?" test behind Settings → Brand Assets (UX-16).
 *
 * An upload there only changes what is on screen: nothing is live until "Save brand assets" is
 * pressed. The toast used to say "logo horizontal dark uploaded" (the file's internal name), as if
 * it were done. Each asset is called what a person calls it, and the toast says the one thing that
 * is not obvious: press Save. The card compares what is on screen with what was last loaded or
 * saved, so "Unsaved changes" is shown only when something really differs.
 */
import type { BrandingConfig, BrandingUploadKind } from '@/lib/actions/branding'

/**
 * What a person calls each asset: the label of its box on the card, word for word (a toast that said
 * "Light-background logo uploaded" sent a person looking for a box with another name, final review
 * R3a-08; brand-assets.test.ts compares these with the card's own labels).
 */
export const ASSET_NAMES: Record<BrandingUploadKind, string> = {
  logo: 'General / fallback logo',
  favicon: 'Favicon',
  'logo-icon': 'Logo Icon',
  'logo-horizontal': 'Logo Horizontal — light backgrounds',
  'logo-horizontal-dark': 'Logo Horizontal — dark backgrounds',
  'portal-login-image': 'Sign-in photo',
  'pwa-login-image': 'Patient app picture',
}

export function assetName(kind: BrandingUploadKind): string {
  return ASSET_NAMES[kind]
}

/** The toast after an upload: it is on screen, not live, and what to press. */
export function uploadedMessage(kind: BrandingUploadKind, saveLabel: string): string {
  return `${assetName(kind)} uploaded. Press ${saveLabel} to use it.`
}

/** The toast after login photos were added (several can be picked at once). */
export function photosAddedMessage(count: number, saveLabel: string): string {
  return count === 1
    ? `Photo added. Press ${saveLabel} to use it.`
    : `${count} photos added. Press ${saveLabel} to use them.`
}

/** The chip beside the Save button while something differs from what was last saved. */
export const UNSAVED_LABEL = 'Unsaved changes'

/**
 * A config as Save would send it: phone boxes trimmed and the empty ones dropped (an empty box that
 * Save would discard is not a change). Compared as text.
 */
export function snapshotOf(config: BrandingConfig): string {
  return JSON.stringify({
    ...config,
    phones: config.phones.map((phone) => phone.trim()).filter(Boolean),
  })
}

/** Does what is on screen differ from what was last loaded or saved? Nothing loaded: nothing unsaved. */
export function isUnsaved(saved: string | null, current: BrandingConfig | null): boolean {
  if (saved === null || current === null) return false
  return snapshotOf(current) !== saved
}
