/**
 * Whose password an e-mailed reset link is about to set (P1-16, P1-23).
 *
 * Better Auth stores the link's token as the verification `reset-password:<token>`, whose value is
 * the user id (`dist/api/routes/password.mjs`). Two places need the owner before Better Auth's
 * `/reset-password` runs and spends the token: the `before` hook in auth.ts (the password must not
 * contain the owner's e-mail address) and the catch-all in app.ts (the audit row names the owner).
 * Both read through Better Auth's own `internalAdapter`, so they see exactly what the endpoint will.
 */

/** Better Auth's own account reads (its `internalAdapter`), as far as this needs them. */
export interface AccountReads {
  findUserById(
    userId: string
  ): Promise<{ id: string; name?: string | null; email?: string | null } | null>
  findVerificationValue(identifier: string): Promise<{ value: string } | null>
}

/**
 * The owner of a reset token: id, name and e-mail address. Only read — the token stays for the
 * endpoint to spend. Null when the token is unknown or a read fails.
 */
export async function resetTokenOwner(
  accounts: AccountReads,
  token: string
): Promise<{ id: string; name: string | null; email: string | null } | null> {
  try {
    const verification = await accounts.findVerificationValue(`reset-password:${token}`)
    if (!verification?.value) return null
    const owner = await accounts.findUserById(verification.value)
    if (!owner?.id) return null
    return { id: owner.id, name: owner.name ?? null, email: owner.email ?? null }
  } catch {
    return null
  }
}
