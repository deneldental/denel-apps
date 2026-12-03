/**
 * "Dr." in front of a doctor's name, unless the name already carries a title ("Dr. Kofi", "Mr Dan", "Prof. Ama"):
 * the portal's one rule, which is the server's too (the confirmation text, the appointment lists and the page
 * behind the reminder link use the same function through `backend/src/lib/doctor-name.ts`).
 *
 * The rule lives once, in `@denel/utils` (`packages/utils/src/doctor-title.ts`); this file keeps the path the
 * portal's screens have always imported it from. Do not write a second copy here (Task 8.22-F fix round 1, I-2):
 * cutting a leading "Dr" off with a pattern first, as the bell did, turned "Drew Mensah" into "Dr. ew Mensah".
 */
export { withDoctorTitle } from '@denel/utils'
