/**
 * One password policy, applied at every place a password can be set (L9), and the same
 * function on every screen that asks for one (production walkthrough P1-16).
 *
 * There were three rules and no policy: `staff-core.ts` required 10 characters,
 * `staff-portal.ts` required 8, and `routes/users.ts` went through Better Auth
 * and got whatever its default was. The same account could be given a password
 * one route would have rejected, which makes the strongest rule decorative. The
 * screens kept copies of their own (8, 10, 12 without the word list), so a password
 * a screen let through could still be refused by the server, or the other way round.
 *
 * ─── Why length and not character classes ──────────────────────────────────
 * Deliberately no "must contain an uppercase, a digit and a symbol". NIST
 * SP 800-63B recommends against composition rules: they push people toward
 * predictable mutations (`Password1!`) that are weaker than a longer passphrase,
 * and they are the main reason passwords get written down. Length is the control
 * that actually correlates with strength, so the minimum is raised to 12 and
 * everything else is a denylist of things that are weak regardless of length.
 *
 * ─── What this does NOT do ─────────────────────────────────────────────────
 *   - No breach-corpus check. Doing it properly means a k-anonymity lookup
 *     against Have I Been Pwned on the password-set path, which adds an
 *     outbound network dependency to authentication. Worth adding; it needs a
 *     decision about failure mode (fail open or closed) that belongs to whoever
 *     owns the deployment, not to this file.
 *   - No full reuse history. That needs a password-history table. The backend
 *     refuses setting a password back to the current one (`isSameAsCurrent` in
 *     backend/src/lib/password-policy.ts), which needs the stored hash.
 */

export const MIN_PASSWORD_LENGTH = 12
/** Upper bound so a multi-megabyte body cannot turn argon2id into a CPU attack. */
export const MAX_PASSWORD_LENGTH = 200

/**
 * Passwords that are weak no matter how long they are. Not a breach corpus — just the handful that
 * show up in this kind of system, plus the brand names an attacker would try first here.
 *
 * A password is refused when it CONTAINS one of these, in any case and inside a longer word. That
 * is on purpose and stays: matching whole words only would let "Admin2026Admin" through. The price
 * is that "accidental" holds "dental"; the refusal therefore names the word and says it is
 * "inside another word" (UX-35), instead of leaving the person to find it.
 */
export const DENIED_PASSWORD_WORDS = [
  'password',
  'passw0rd',
  'qwerty',
  'letmein',
  'welcome',
  'admin',
  'changeme',
  'denel',
  'framada',
  'dental',
  'clinic',
] as const

/** The denied words that are the clinic's own: the refusal then says to choose something unrelated to it. */
const CLINIC_WORDS: readonly string[] = ['denel', 'framada', 'dental', 'clinic']

/**
 * The words the hint does not print: a spelling of "password" (its refusal still names it) and the
 * old template's name, which nobody types now. The clinic's own words it prints as the clinic's name.
 */
const LEFT_OUT_OF_HINT: readonly string[] = ['passw0rd', 'framada']

/** `"a"`, `"a" or "b"`, `"a", "b" or "c"`. */
function quotedOr(words: readonly string[]): string {
  const quoted = words.map((word) => `"${word}"`)
  if (quoted.length <= 1) return quoted[0] ?? ''
  return `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}`
}

const HINT_EASY_WORDS = DENIED_PASSWORD_WORDS.filter(
  (word) => !CLINIC_WORDS.includes(word) && !LEFT_OUT_OF_HINT.includes(word)
)
const HINT_CLINIC_WORDS = DENIED_PASSWORD_WORDS.filter(
  (word) => CLINIC_WORDS.includes(word) && !LEFT_OUT_OF_HINT.includes(word)
)

/**
 * The rule, shown wherever a password is chosen: the length, and the words and the address it may
 * not contain, in plain language (UX-35: people used to find the word list only by being refused).
 * It speaks of "the account", not "your" account: on Add Staff, Edit access, Add specialist, Grant
 * login and the registration approval an administrator is choosing someone else's password.
 */
export const PASSWORD_RULE_HINT = `Use at least ${MIN_PASSWORD_LENGTH} characters, such as a short phrase you can remember. It cannot contain the account's email address or these words, even inside a longer word: ${quotedOr(HINT_EASY_WORDS)}, or the clinic's name (${quotedOr(HINT_CLINIC_WORDS)}).`

/**
 * What the text-code password reset says while the person waits for the code (UX-34, portal and HR
 * app). A number that is not on an active account (unknown, deactivated) is sent nothing, and the
 * server cannot say so without revealing which numbers are real, so the page does not claim "we
 * sent a code": it says what may happen, what to try, and who to ask.
 */
export const RESET_CODE_NOTE =
  'If this number is on an active account, a code arrives within a minute. Nothing yet? Check the number, send the code again, or ask your administrator.'

/** The button that asks for the code again (the same request the first step makes). */
export const RESET_CODE_RESEND_LABEL = 'Send the code again'

/** Said after "Send the code again" went through: true whether or not the number is on an account. */
export const RESET_CODE_RESENT =
  'We asked for a new code. If this number is on an active account, it arrives within a minute.'

/**
 * What My profile says, beside the password form, to the recovery administrator (audit 2, L2-13).
 * The seeded administrator's password is set again from the stored value (SEED_ADMIN_PASSWORD) every
 * time the system is updated, so a password changed in the app is silently undone: the person finds
 * "Invalid email or password" the next morning. That account is the way back in, so the update
 * keeps it reachable; the note says so, and what to do instead. The backend tells the screens which
 * account this is (`recoveryAccount` in GET /api/auth/permissions); both My profile pages show this
 * sentence, from here, in the same block (`RecoveryAccountNote` in `@denel/ui/blocks`).
 */
export const RECOVERY_ACCOUNT_NOTE =
  'This is the recovery administrator account. Its password is reset to the stored value every time the system is updated, so a password you set here will not last. Create your own administrator account for daily use.'

export interface PasswordPolicyResult {
  ok: boolean
  error?: string
}

/**
 * Check a candidate password against the policy.
 *
 * `identifier` is the account's email or staff id when known: a password that
 * contains it is guessable by anyone who knows who the account belongs to,
 * which for staff accounts is everyone in the building.
 */
export function checkPasswordPolicy(
  password: string,
  identifier?: string | null
): PasswordPolicyResult {
  if (typeof password !== 'string' || password.length === 0) {
    return { ok: false, error: 'Password is required.' }
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters. A short phrase you can remember is stronger than a short password with symbols in it.`,
    }
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, error: `Password must be at most ${MAX_PASSWORD_LENGTH} characters.` }
  }

  const lower = password.toLowerCase()

  // Every denied word found is named at once, so the person is not refused again for the next one.
  const found = DENIED_PASSWORD_WORDS.filter((bad) => lower.includes(bad))
  if (found.length > 0) {
    const advice = found.some((word) => CLINIC_WORDS.includes(word))
      ? 'Choose something unrelated to the clinic.'
      : 'Choose something harder to guess.'
    return {
      ok: false,
      error: `The password cannot contain ${quotedOr(found)}, even inside another word. ${advice}`,
    }
  }

  // A single repeated character, or a straight run of digits, passes a length
  // check while carrying almost no entropy.
  if (/^(.)\1+$/.test(password)) {
    return { ok: false, error: 'Password cannot be a single repeated character.' }
  }
  if (/^\d+$/.test(password)) {
    return { ok: false, error: 'Password cannot be only digits.' }
  }

  if (identifier) {
    const local = identifier.split('@')[0]?.toLowerCase().trim()
    if (local && local.length >= 3 && lower.includes(local)) {
      // Names the part it found, and says it of "the account": the person choosing may be an
      // administrator setting someone else's password.
      return {
        ok: false,
        error: `The password cannot contain "${local}": the part of the account's email address before the @, or its staff ID.`,
      }
    }
  }

  return { ok: true }
}

/**
 * `forced`: replacing a password someone else set (the change screen a first sign-in is sent to).
 * `own`: changing one's own password from My profile. Only the wording differs.
 */
export type PasswordChangeMode = 'forced' | 'own'

export interface PasswordChangeInput {
  /** The password the person signs in with now. */
  current: string
  next: string
  confirm: string
  /** The account's e-mail address or staff ID, when known. */
  identifier?: string | null
  mode: PasswordChangeMode
}

export type PasswordChangeResult = { ok: true } | { ok: false; error: string }

/**
 * What is wrong with a change-password form, in words for the person, checked in this order:
 * the current password is there, the confirmation matches, the new one differs from the current
 * one, then the policy. The server checks all of it again; this spares a round trip.
 */
export function validatePasswordChange(input: PasswordChangeInput): PasswordChangeResult {
  const { current, next, confirm, identifier, mode } = input
  const given = mode === 'forced'
  if (!current) {
    return {
      ok: false,
      error: given ? 'Enter the password you were given.' : 'Enter your current password.',
    }
  }
  if (next !== confirm) return { ok: false, error: 'The two new passwords do not match.' }
  if (next === current) {
    return {
      ok: false,
      error: given
        ? 'Choose a password different from the one you were given.'
        : 'Choose a password different from your current one.',
    }
  }
  const policy = checkPasswordPolicy(next, identifier)
  if (!policy.ok) return { ok: false, error: policy.error ?? 'Choose a different password.' }
  return { ok: true }
}
