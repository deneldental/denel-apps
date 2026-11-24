import { withDoctorTitle } from '@/shared/utils/doctor-title'

/** A blocked time as the list answers it, as far as its doctor goes. */
type BlockWithDoctor = { doctor?: { user?: { name?: string | null } | null } | null }

/** What the calendar writes for a block when the doctor is not named. */
const UNNAMED_BLOCK_TITLE = 'Doctor Blocked'

/**
 * The doctor a blocked time is for, "Dr. Mathias Elorm", or `null` when nobody is named. The server builds
 * `doctor.user` for every sort of doctor (one made by Add specialist has no login of his own, and his name is
 * the specialist's), so this reads that and puts the title on once. The Blocked list, the calendar chip and
 * the details dialog all read it here, each with its own words for "nobody is named" ("Doctor", "Doctor
 * Blocked", "Unknown Doctor"): none keeps its own `?.user?.name ?? ...` (P2-151).
 */
export function blockDoctorName(block: BlockWithDoctor): string | null {
  const name = block.doctor?.user?.name?.trim()
  return name ? withDoctorTitle(name) : null
}

/** A block's chip on the calendar: "Dr. Mathias Elorm · Blocked", or "Doctor Blocked" when the doctor is not named. */
export function blockChipTitle(block: BlockWithDoctor): string {
  const name = blockDoctorName(block)
  return name ? `${name} · Blocked` : UNNAMED_BLOCK_TITLE
}
