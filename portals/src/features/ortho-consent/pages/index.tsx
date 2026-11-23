import { useEffect } from 'react'
import { getOrthoConsentForms } from '@/lib/actions/ortho-consent'
import { useLoading } from '@/lib/loading-context'
import { useCan } from '@/lib/permissions-context'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { OrthoConsentContent } from './ortho-consent-content'

export default function OrthoConsentPage() {
  // Consent forms are a clinical record — gate on the permission each action asks of the backend, not
  // on the role: uploading a signed form needs `ortho_consent:create` (`POST /api/ortho-consent`,
  // `/process`) and deleting one `ortho_consent:delete`. `update` is neither: holding it alone offered
  // both buttons and the server refused both.
  const canUpload = useCan('ortho_consent', 'create')
  const canDelete = useCan('ortho_consent', 'delete')
  const { setIsLoading } = useLoading()

  const formsQuery = useApiQuery(queryKeys.orthoConsent.list(), () => getOrthoConsentForms())
  const consentForms = formsQuery.data ?? []

  useEffect(() => {
    setIsLoading(formsQuery.isFetching)
  }, [formsQuery.isFetching, setIsLoading])

  if (formsQuery.isLoading) return null

  return (
    <OrthoConsentContent
      consentForms={consentForms}
      canUpload={canUpload}
      canDelete={canDelete}
      onReload={() => formsQuery.refetch()}
    />
  )
}
