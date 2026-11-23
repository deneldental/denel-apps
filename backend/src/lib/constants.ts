import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'

// Currency
export const CURRENCY = 'GHS'

// SMS
export const DEFAULT_COUNTRY_CODE = '233'
export const PHONE_NUMBER_REGEX = /^\d{10,}$/

// Birthday lookup window
export const BIRTHDAY_LOOKUP_DAYS = 30

// Date formats
export const DATE_FORMAT = 'yyyy-MM-dd'
export const DATETIME_FORMAT = 'yyyy-MM-dd HH:mm:ss'

// Patient ID
export const PATIENT_ID_PREFIX = 'FD'
export const PATIENT_ID_LENGTH = 6

// Pagination
export const DEFAULT_PAGE_SIZE = 50
export const MAX_PAGE_SIZE = 100

// Request body size limits (bytes)
export const LIMITS = {
  BODY_SIZE_GENERAL: 1 * 1024 * 1024, // 1 MB for JSON/form payloads
  BODY_SIZE_UPLOAD: 25 * 1024 * 1024, // 25 MB for file uploads
} as const

// Database
export const DEFAULT_POOL_SIZE = 20
export const DEFAULT_IDLE_TIMEOUT = 30000
export const DEFAULT_CONNECTION_TIMEOUT = 10000

// Cache TTL (seconds)
export const CACHE_TTL = {
  SHORT: 60, // 1 minute
  MEDIUM: 300, // 5 minutes
  LONG: 3600, // 1 hour
  DAY: 86400, // 24 hours
} as const

// SMS Templates (defaults) — the shipped texts, held once in SMS_TEMPLATE_REGISTRY
// (@denel/utils) with the placeholders each one can use. The senders read the
// registry; these names are kept for scripts/smoke-test-sms.ts.
export const DEFAULT_SMS_TEMPLATES = {
  appointment: SMS_TEMPLATE_REGISTRY['appointment:scheduled'].defaultText,
  payment: SMS_TEMPLATE_REGISTRY['payment:confirmation'].defaultText,
  paymentPlan: SMS_TEMPLATE_REGISTRY['payment:with_balance'].defaultText,
  paymentPlanCreated: SMS_TEMPLATE_REGISTRY['payment_plan:created'].defaultText,
  welcome: SMS_TEMPLATE_REGISTRY['patient:welcome'].defaultText,
} as const
