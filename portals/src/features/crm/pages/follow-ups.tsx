import { PhoneCall } from 'lucide-react'
import { getCrmFollowUps } from '@/lib/actions/crm'
import { useClinicSmsName } from '@/shared/hooks/use-clinic-sms-name'
import { CampaignPageShell } from '../components/campaign-page-shell'
import { useCrmCampaignEntries } from '../hooks/use-crm-campaign-entries'

export default function FollowUpsPage() {
  // The clinic's name as every patient text says it: Clinic Info's Short name.
  const clinicName = useClinicSmsName()
  const { entries, loading } = useCrmCampaignEntries('follow-ups', getCrmFollowUps)

  return (
    <CampaignPageShell
      title="Follow-ups"
      subtitle="Patients treated 48–72 hours ago who deserve a check-in SMS."
      icon={PhoneCall}
      contextColumnLabel="Last visit"
      entries={entries}
      loading={loading}
      buildMessage={(entry) =>
        `Hello ${entry.patientName}, this is ${clinicName}. We hope you're recovering well after your recent visit. Please reply if you have any concerns.`
      }
      buildBulkMessage={() =>
        `Hello, this is ${clinicName}. We hope you're recovering well after your recent visit. Please reply if you have any concerns.`
      }
    />
  )
}
