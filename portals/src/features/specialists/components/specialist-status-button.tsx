import { stillCannotSignIn } from '@denel/rbac'
import { UserCheck, UserX } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  deactivateSpecialist,
  reactivateSpecialist,
  type Specialist,
  type SpecialistLoginOutcome,
} from '@/lib/actions/specialists'
import { ACTIONS, MODULES } from '@/lib/modules'
import { useCan } from '@/lib/permissions-context'
import { Button } from '@/shared/components/ui/button'
import { DeleteConfirmationDialog } from '@/shared/components/ui/delete-confirmation-dialog'

interface SpecialistStatusButtonProps {
  specialist: Specialist
  /** Called after the status changed, so the page and list can refetch. */
  onChanged: () => void
}

/**
 * Deactivate / reactivate a specialist.
 *
 * Deactivating is the delete-side privilege (`specialists:delete`); bringing
 * someone back is an ordinary update. Each side is shown only to a caller who
 * holds the matching permission, and the backend enforces the same split — this
 * isn't the gate, just no point offering a button that always 403s.
 *
 * The confirmation says what actually happens, including the login: the backend
 * closes it (the code's word is "suspends") and ends open sessions on deactivation, because the
 * flag alone only hides a doctor from scheduling.
 *
 * For a specialist with a login the backend adds two rules (sec-2): nobody deactivates their own
 * account, and a login only an Administrator may manage is theirs to suspend or restore. The page
 * is told, for this viewer, when the server would refuse (`statusRefusal`); the button is then
 * disabled with the server's sentence written beside it. If the server refuses anyway at confirm
 * (the page was loaded before the account changed hands), the dialog says why and stays open.
 */
export function SpecialistStatusButton({ specialist, onChanged }: SpecialistStatusButtonProps) {
  const canDeactivate = useCan(MODULES.SPECIALISTS, ACTIONS.DELETE)
  const canReactivate = useCan(MODULES.SPECIALISTS, ACTIONS.UPDATE)
  const [open, setOpen] = useState(false)
  // What the server refused at confirm, when it was about who may do this.
  const [refusedAtConfirm, setRefusedAtConfirm] = useState<string | null>(null)

  const isActive = specialist.isActive
  if (isActive ? !canDeactivate : !canReactivate) return null

  const hasLogin = Boolean(specialist.userId)
  const refusal = specialist.statusRefusal ?? null

  async function handleConfirm() {
    const res = isActive
      ? await deactivateSpecialist(specialist.id)
      : await reactivateSpecialist(specialist.id)
    if (!res.success) {
      // A refusal about WHO may (not a plain failure) is said in the dialog itself.
      if (res.code === 'OWN_ACCOUNT' || res.code === 'ADMINISTRATOR_ONLY') {
        setRefusedAtConfirm(res.error ?? null)
      }
      toast.error(res.error ?? `Could not ${isActive ? 'deactivate' : 'reactivate'} specialist`)
      // Throwing keeps the dialog open so the admin can retry or cancel.
      throw new Error(res.error ?? 'Request failed')
    }
    // Reactivating someone whose login STAYS closed (their staff record is still inactive, or it was
    // closed for another reason such as offboarding): say so and why, as the HR app does, instead of
    // "reactivated" for a person who still cannot sign in (UX-21). The server tells us in `login`.
    const login = isActive ? undefined : (res as { login?: SpecialistLoginOutcome }).login
    if (login?.state === 'suspended') {
      toast.warning(
        stillCannotSignIn({
          name: specialist.name,
          reactivating: 'specialist',
          heldBy: login.heldBy,
        })
      )
    } else {
      toast.success(`${specialist.name} ${isActive ? 'deactivated' : 'reactivated'}`)
    }
    onChanged()
  }

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (!next) setRefusedAtConfirm(null)
  }

  // "Deactivated" is a person who cannot sign in until they are reactivated; "offboarded" is one who
  // has left. The words "suspended" and "banned" are how the code stores it, not what anyone reads.
  const description = isActive
    ? `They will no longer appear when booking appointments. Existing appointments, invoices and commission history are kept.${
        hasLogin
          ? ' They cannot sign in to the portal until you reactivate them, and any open sessions end immediately.'
          : ''
      } You can reactivate them at any time.`
    : `They will appear in appointment booking again.${
        hasLogin
          ? ' They can sign in to the portal again, unless their login was deactivated for another reason, for example when they were offboarded.'
          : ''
      }`

  return (
    <div className="flex items-center gap-3">
      {refusal && (
        <p className="max-w-xs text-right text-xs text-muted-foreground" role="note">
          {refusal}
        </p>
      )}
      {isActive ? (
        <Button
          variant="outline"
          size="sm"
          className="text-destructive hover:text-destructive"
          disabled={refusal !== null}
          onClick={() => setOpen(true)}
        >
          <UserX className="mr-2 h-3.5 w-3.5" />
          Deactivate
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          disabled={refusal !== null}
          onClick={() => setOpen(true)}
        >
          <UserCheck className="mr-2 h-3.5 w-3.5" />
          Reactivate
        </Button>
      )}

      <DeleteConfirmationDialog
        open={open}
        onOpenChange={handleOpenChange}
        onConfirm={handleConfirm}
        tone="default"
        confirmLabel={isActive ? 'Deactivate' : 'Reactivate'}
        title={isActive ? `Deactivate ${specialist.name}?` : `Reactivate ${specialist.name}?`}
        description={refusedAtConfirm ?? description}
      />
    </div>
  )
}
