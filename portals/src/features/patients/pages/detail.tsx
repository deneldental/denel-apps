import { FileQuestion } from 'lucide-react'
import { useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { PatientDetailContent } from '@/features/patients/components/patient-detail-content'
import { getPatient } from '@/lib/actions/patients'
import { errorHttpStatus, useApiQuery, useRetryUnlessNotFound } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { EmptyState } from '@/shared/components/empty-state'
import { usePermissions } from '@/shared/hooks/use-permissions'

/**
 * Takes focus when the element appears. A ref callback with a stable identity (it lives here, not inside the
 * component), so a re-render never calls it again and never pulls focus back from where the person has moved it.
 * A ref and not an effect: this file imports an action, and a new `useEffect` would trip `data-refresh-guard`.
 */
function focusOnMount(el: HTMLElement | null) {
  el?.focus()
}

export default function PatientPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { hasPermission, isLoading: permissionsLoading, isAdmin } = usePermissions()
  const isClinicalUser =
    hasPermission('medical_records', 'read') && !hasPermission('appointments', 'create')
  const canEdit = hasPermission('patients', 'update')

  // Only the patient record is fetched here. The payments list and the
  // payment plan used to be fetched alongside it and handed to
  // `PatientDetailContent` as props it never read — two round trips whose
  // results were discarded. The financial figures the pane does render now
  // come from the single `/api/patients/:id/summary` aggregate it fetches
  // itself. A 404 is an answer here ("not available"), so it is not asked for again (the state shows at
  // once, not after the app's one retry); any other failure keeps the app's own retry.
  const retryUnlessNotFound = useRetryUnlessNotFound()
  const patientQuery = useApiQuery(
    queryKeys.patients.detail(id ?? ''),
    () => getPatient(id as string),
    { enabled: !!id && !permissionsLoading, retry: retryUnlessNotFound }
  )

  // An archived patient is visible only to an administrator: for anyone else the server answers 404, the
  // same as for a record that is not there, so the page says "not available" instead of leaving for the
  // list without a word. It decides on the HTTP status the client saw, never on the words of the error.
  // Any other failure goes back to the list, as it always did.
  const notAvailable = errorHttpStatus(patientQuery.error) === 404

  useEffect(() => {
    if (!id || (patientQuery.isError && !notAvailable)) {
      navigate('/patients')
    }
  }, [id, patientQuery.isError, notAvailable, navigate])

  if (permissionsLoading || patientQuery.isLoading) return null
  // Before the data check: a record that was open when an administrator archived it still has its data in
  // the cache, and the next read answers 404.
  if (notAvailable) {
    // The row or link the person clicked has unmounted, so focus would fall to the body and nothing would be
    // announced: the state is the page's heading (h1) and its container takes focus (programmatic only: no ring).
    // An administrator sees archived patients, so for them a 404 means the record is not there.
    return (
      <div ref={focusOnMount} tabIndex={-1} className="outline-none">
        <EmptyState
          icon={FileQuestion}
          title="This patient record is not available."
          titleAs="h1"
          description={
            isAdmin
              ? 'It may have been permanently deleted, or the link may be wrong.'
              : 'It may have been archived; ask an administrator.'
          }
          action={{ label: 'Back to Patient Records', onClick: () => navigate('/patients') }}
        />
      </div>
    )
  }
  if (!patientQuery.data) return null

  return (
    <PatientDetailContent
      patient={patientQuery.data}
      isAdmin={isAdmin}
      isDoctor={isClinicalUser}
      canViewMedicalRecords={hasPermission('medical_records', 'read')}
      canEdit={canEdit}
    />
  )
}
