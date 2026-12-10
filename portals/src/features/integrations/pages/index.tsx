import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Clock,
  Cloud,
  CreditCard,
  Database,
  ExternalLink,
  Folder,
  Globe,
  ImageIcon,
  Mail,
  MessageSquare,
  Phone,
  Zap,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  emailTileNote,
  emailTileStatus,
  type HubStatus,
  providerNames,
  STATUS_LABEL,
  storageWarning,
  visibleTiles,
} from '@/features/integrations/lib/hub-tiles'
import { listApiKeys } from '@/lib/actions/api-keys'
import { getGoogleOAuthConfig } from '@/lib/actions/google-calendar'
import { getGoogleContactsStatus } from '@/lib/actions/google-contacts'
import {
  getAnvizStatus,
  getBackupStatus,
  getCloudinaryStatus,
  getCronEngineStatus,
  getDoSpacesStatus,
  getEmailIntegrationStatus,
  getHubtelStatus,
  getNeonStorageStatus,
  getR2Status,
  getStorageRouting,
  getUpstashStatus,
} from '@/lib/actions/integrations'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import { Card, CardContent } from '@/shared/components/ui/card'

/**
 * `not_set_up` and `unknown` are what the page can truthfully say about something it cannot
 * configure itself (e-mail): the server has no key, or the page could not find out. A status call
 * that FAILED is `unknown` ("Couldn't check") — never `needs_config`, which claims a setup problem
 * the page did not see.
 */
type StatusKind = HubStatus

type Integration = {
  id: string
  name: string
  description: string
  icon: React.ReactNode
  /** Static fallback. Overridden by live fetch when a resolver is registered. */
  status: 'connected' | 'disconnected' | 'needs_config'
  docsHref?: string
  configHref?: string
}

/**
 * Per-integration live status resolver. Only integrations with a backing
 * config endpoint live here — placeholders (Paystack, WhatsApp etc.) fall
 * through to the static `status` baked into INTEGRATIONS.
 */
const STATUS_RESOLVERS: Record<string, () => Promise<StatusKind>> = {
  'google-calendar': async () => {
    const res = await getGoogleOAuthConfig()
    if (!res.success || !res.data) return 'needs_config'
    return res.data.source !== 'none' && res.data.clientId && res.data.hasClientSecret
      ? 'connected'
      : 'needs_config'
  },
  'google-contacts': async () => {
    const res = await getGoogleContactsStatus()
    if (!res.success || !res.data) return 'needs_config'
    if (!res.data.configured) return 'needs_config'
    return res.data.connected ? 'connected' : 'disconnected'
  },
  'hubtel-sms': async () => {
    const res = await getHubtelStatus()
    if (!res.success || !res.data) return 'unknown'
    return res.data.hasClientId && res.data.hasClientSecret ? 'connected' : 'needs_config'
  },
  // E-mail is set on the server, not on this page: the server says only whether it holds the key.
  'resend-email': async () => emailTileStatus(await getEmailIntegrationStatus()),
  'cloudflare-r2': async () => {
    const res = await getR2Status()
    if (!res.success || !res.data) return 'unknown'
    return res.data.hasAccessKey && res.data.hasSecretKey && res.data.bucket
      ? 'connected'
      : 'needs_config'
  },
  'neon-storage': async () => {
    const res = await getNeonStorageStatus()
    if (!res.success || !res.data) return 'unknown'
    return res.data.hasAccessKey && res.data.hasSecretKey && res.data.bucket
      ? 'connected'
      : 'needs_config'
  },
  'do-spaces': async () => {
    const res = await getDoSpacesStatus()
    return res.success && res.data?.hasAccessKey && res.data?.hasSecretKey && res.data?.bucket
      ? 'connected'
      : 'needs_config'
  },
  cloudinary: async () => {
    const res = await getCloudinaryStatus()
    return res.success && res.data?.enabled && res.data?.hasApiKey && res.data?.hasApiSecret
      ? 'connected'
      : 'needs_config'
  },
  'db-backup': async () => {
    const res = await getBackupStatus()
    if (!res.success || !res.data) return 'unknown'
    return res.data.hasConnectionString && res.data.enabled ? 'connected' : 'needs_config'
  },
  upstash: async () => {
    const res = await getUpstashStatus()
    return res.success && res.data?.hasQstashToken && res.data?.hasRedisRestToken
      ? 'connected'
      : 'needs_config'
  },
  'cron-engine': async () => {
    const res = await getCronEngineStatus()
    if (!res.success || !res.data) return 'unknown'
    return res.data.config.nodeCronEnabled || res.data.config.qstashEnabled
      ? 'connected'
      : 'needs_config'
  },
  'storage-routing': async () => {
    const res = await getStorageRouting()
    if (!res.success || !res.data) return 'unknown'
    const configured = new Set(res.data.providers.filter((p) => p.configured).map((p) => p.id))
    const missing = Object.values(res.data.routing).filter((id) => !configured.has(id))
    return missing.length === 0 ? 'connected' : 'needs_config'
  },
  'website-booking': async () => {
    const res = await listApiKeys()
    const active = (res.data ?? []).some((k) => !k.revokedAt)
    return res.success && active ? 'connected' : 'needs_config'
  },
  anviz: async () => {
    const res = await getAnvizStatus()
    return res.success &&
      res.data?.hasWebhookPassword &&
      res.data?.hasApiKey &&
      res.data?.hasApiSecret
      ? 'connected'
      : 'needs_config'
  },
}

const INTEGRATIONS: Integration[] = [
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    description:
      'Per-user outbound sync — your assigned appointments mirror to your Google Calendar.',
    icon: <Calendar className="h-5 w-5" />,
    status: 'needs_config',
    configHref: '/integrations/google-calendar',
  },
  {
    id: 'hubtel-sms',
    name: 'Hubtel SMS',
    description:
      "Sends the clinic's text messages to patients: appointment reminders, recalls and confirmations.",
    icon: <Phone className="h-5 w-5" />,
    status: 'connected',
    configHref: '/integrations/hubtel',
  },
  {
    id: 'resend-email',
    name: 'Resend',
    description: 'Sends receipts, reports and notifications by email.',
    icon: <Mail className="h-5 w-5" />,
    status: 'needs_config',
  },
  {
    id: 'cloudflare-r2',
    name: 'Cloudflare R2',
    description: 'Where the clinic keeps photos, documents, X-rays and backups.',
    icon: <Cloud className="h-5 w-5" />,
    status: 'connected',
    configHref: '/integrations/r2',
  },
  {
    id: 'neon-storage',
    name: 'Neon Object Storage',
    description: "Where the nightly database backup can be saved, in the clinic's Neon project.",
    icon: <Cloud className="h-5 w-5" />,
    status: 'needs_config',
    configHref: '/integrations/neon-storage',
  },
  {
    id: 'do-spaces',
    name: 'DigitalOcean Spaces',
    description: 'S3-compatible object storage hosted by DigitalOcean.',
    icon: <Cloud className="h-5 w-5" />,
    status: 'disconnected',
    configHref: '/integrations/do-spaces',
  },
  {
    id: 'cloudinary',
    name: 'Cloudinary',
    description: 'Image/video CDN with on-the-fly transformations. Routes uploads when enabled.',
    icon: <ImageIcon className="h-5 w-5" />,
    status: 'needs_config',
    configHref: '/integrations/cloudinary',
  },
  {
    id: 'db-backup',
    name: 'Database Backup',
    description:
      "Copies of the clinic's database, made on a schedule and saved to your file storage.",
    icon: <Database className="h-5 w-5" />,
    status: 'needs_config',
    configHref: '/integrations/backup',
  },
  {
    id: 'upstash',
    name: 'Upstash',
    description:
      'QStash powers scheduled cron jobs; Redis provides distributed locking so jobs only run once across instances.',
    icon: <Zap className="h-5 w-5" />,
    status: 'needs_config',
    configHref: '/integrations/upstash',
  },
  {
    id: 'cron-engine',
    name: 'Scheduled jobs',
    description:
      "Runs the clinic's timed tasks, such as sending reminders. See when each last ran.",
    icon: <Clock className="h-5 w-5" />,
    status: 'needs_config',
    configHref: '/integrations/cron-engine',
  },
  {
    id: 'storage-routing',
    name: 'Storage Routing',
    description:
      'Choose where each kind of file is kept: patient records, staff files, system documents and the rest.',
    icon: <Folder className="h-5 w-5" />,
    status: 'needs_config',
    configHref: '/integrations/storage-routing',
  },
  {
    id: 'hubtel-pay',
    name: 'Hubtel Payments',
    description: 'Online payment processing (momo, card, bank).',
    icon: <CreditCard className="h-5 w-5" />,
    status: 'disconnected',
  },
  {
    id: 'paystack',
    name: 'Paystack',
    description: 'Alternative payment processor for Ghana.',
    icon: <CreditCard className="h-5 w-5" />,
    status: 'disconnected',
  },
  {
    id: 'google-contacts',
    name: 'Google Contacts',
    description:
      'Per-user outbound sync — push patient contacts into your Google Contacts. Shares the Google Calendar OAuth credentials.',
    icon: <BookOpen className="h-5 w-5" />,
    status: 'needs_config',
    configHref: '/integrations/google-calendar',
  },
  {
    id: 'website-booking',
    name: 'Website Bookings',
    description:
      'Issue API keys the marketing website uses to submit booking requests. Generate, test, and revoke per-site keys.',
    icon: <Globe className="h-5 w-5" />,
    status: 'needs_config',
    configHref: '/integrations/website-bookings',
  },
  {
    id: 'whatsapp-business',
    name: 'WhatsApp Business API',
    description: 'Automated WhatsApp dispatch (X-ray share links, reminders).',
    icon: <MessageSquare className="h-5 w-5" />,
    status: 'disconnected',
  },
  {
    id: 'anviz',
    name: 'Anviz Attendance',
    description:
      'Biometric attendance integration. Enter your Cloud API keys and configure the webhook URL to automatically synchronize swipes with staff timesheets.',
    icon: <Clock className="h-5 w-5" />,
    status: 'needs_config',
    configHref: '/integrations/anviz',
  },
  {
    id: 'data-sync',
    name: 'Data Sync',
    description: 'Cross-environment data synchronization.',
    icon: <Database className="h-5 w-5" />,
    status: 'connected',
    configHref: '/data-sync',
  },
]

const STATUS_STYLES: Record<StatusKind, string> = {
  connected:
    'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/20 dark:text-emerald-300 dark:border-emerald-800',
  disconnected:
    'bg-muted text-foreground border-border dark:bg-gray-800/50 dark:text-muted-foreground',
  needs_config:
    'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-900/20 dark:text-amber-300',
  not_set_up:
    'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-900/20 dark:text-amber-300',
  unknown: 'bg-muted text-foreground border-dashed border-border dark:bg-gray-800/50',
  checking:
    'bg-muted text-muted-foreground border-border dark:bg-gray-800/30 dark:text-muted-foreground dark:border-gray-700',
}

/** The tiles the page shows (see `HUB_TILE_IDS`); the rest stay defined above and come back by id. */
const TILES = visibleTiles(INTEGRATIONS)
/** Only the shown tiles are asked about — nothing is requested for an integration the page hides. */
const CHECKED_IDS = TILES.map((t) => t.id).filter((id) => id in STATUS_RESOLVERS)

export default function IntegrationsHubPage() {
  // A problem the page SAW (a provider that is not set up) or one it could not look into: the heading
  // says which, so it never claims a setup problem it did not see.
  const [storageNotice, setStorageNotice] = useState<{ title: string; text: string } | null>(null)
  const [liveStatuses, setLiveStatuses] = useState<Record<string, StatusKind>>(() => {
    const initial: Record<string, StatusKind> = {}
    for (const id of CHECKED_IDS) initial[id] = 'checking'
    return initial
  })

  useEffect(() => {
    // Storage routing — keep the warning banner separate from the badge logic.
    const couldNotCheck = {
      title: 'Storage not checked',
      text: 'Could not check where files are stored. Open storage setup to look.',
    }
    getStorageRouting()
      .then((res) => {
        if (!res.success || !res.data) {
          setStorageNotice(couldNotCheck)
          return
        }
        const { routing, providers } = res.data
        const configuredIds = new Set(providers.filter((p) => p.configured).map((p) => p.id))
        const usedProviders = new Set(Object.values(routing))
        const missing = [...usedProviders].filter((id) => !configuredIds.has(id))
        if (missing.length > 0) {
          // By the providers' display names, not "r2, do-spaces".
          setStorageNotice({
            title: 'Storage is not fully set up',
            text: storageWarning(providerNames(missing, providers)),
          })
        } else {
          setStorageNotice(null)
        }
      })
      // A request that breaks outright is the same story: the page could not check.
      .catch(() => setStorageNotice(couldNotCheck))

    // Per-integration live status — all fetched in parallel so the page
    // doesn't wait on the slowest one. A check that fails resolves to
    // "Couldn't check" (never "Needs Config": the page did not see a setup
    // problem), so a flaky endpoint never leaves a card stuck on "Checking…".
    for (const id of CHECKED_IDS) {
      STATUS_RESOLVERS[id]()
        .catch(() => 'unknown' as StatusKind)
        .then((status) => {
          setLiveStatuses((prev) => ({ ...prev, [id]: status }))
        })
    }
  }, [])

  return (
    <div className="p-6 space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Integrations</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Manage connections to third-party services powering the clinic.
        </p>
      </div>

      {storageNotice && (
        <div className="flex items-start gap-3 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
          <div className="flex-1 space-y-1">
            <p className="font-semibold">{storageNotice.title}</p>
            <p className="text-xs leading-relaxed">{storageNotice.text}</p>
          </div>
          <Button size="sm" variant="outline" asChild>
            <Link to="/integrations/storage-routing">Open storage setup</Link>
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {TILES.map((intg) => {
          const status: StatusKind = liveStatuses[intg.id] ?? intg.status
          return (
            <Card
              key={intg.id}
              data-testid={`integration-${intg.id}`}
              className="hover:border-primary/50 transition-colors h-full flex flex-col"
            >
              <CardContent className="p-6 space-y-3 flex-1 flex flex-col justify-center">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-muted">
                      {intg.icon}
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-semibold text-sm truncate">{intg.name}</h3>
                      <Badge
                        variant="outline"
                        data-status={status}
                        className={`text-xs mt-0.5 ${STATUS_STYLES[status]}`}
                      >
                        {STATUS_LABEL[status]}
                      </Badge>
                    </div>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">{intg.description}</p>
                <div className="flex items-center gap-2">
                  {intg.configHref ? (
                    <Button size="sm" variant="outline" asChild className="flex-1">
                      <Link to={intg.configHref}>Configure</Link>
                    </Button>
                  ) : (
                    // Nothing to configure on this page (e-mail is set on the server): say what to
                    // do and who to ask rather than show a button that can never work.
                    <p className="flex flex-1 items-center text-xs text-muted-foreground">
                      {emailTileNote(status)}
                    </p>
                  )}
                  {intg.docsHref && (
                    <Button size="sm" variant="ghost" asChild>
                      <a href={intg.docsHref} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          )
        })}
      </div>
    </div>
  )
}
