// @denel/utils — small, dependency-light helpers reused across backend and
// frontend apps. Pure functions only; no I/O.

export {
  ARRIVED_APPOINTMENT_STATUSES,
  isArrivedAppointmentStatus,
  isBookedAppointmentStatus,
  NOT_BOOKED_APPOINTMENT_STATUSES,
} from './appointment-day-statuses'
export {
  BOOKING_GRACE_MINUTES,
  BOOKING_TIME_PAST_MESSAGE,
  isBookingTimePast,
} from './appointment-time'
export { appointmentTypeLabel, humanizeTypeName } from './appointment-type-label'
export { type Cents, cedisToCents, cents, toCents, ZERO_CENTS } from './cents'
export { cn } from './cn'
export {
  atClockTime,
  type CrmAutomationPolicies,
  DEFAULT_CRM_POLICIES,
  isClockTime,
  isWithinQuietHours,
  normalizeCrmPolicies,
  normalizeSmsTags,
  parseClockTime,
} from './crm-policies'
export {
  centsToInput,
  formatAmount,
  formatCompactNumber,
  formatCurrency,
  formatCurrencyCompact,
  formatPercent,
  inputToCents,
  parseCurrency,
} from './currency'
export {
  ageInYears,
  CLINIC_TIME_ZONE,
  clinicDate,
  clinicDayAndTime,
  clinicStamp,
  formatDate,
  formatDateTime,
  zonedStartOfDay,
} from './date'
export { withDoctorTitle } from './doctor-title'
export { FIRST_NAME_FALLBACK, firstNameOf } from './first-name'
export { type DefaultPatientChargeInput, defaultPatientCharge } from './lab-pricing'
export { Money, type MoneyLike, type RoundingMode } from './money'
export {
  checkPasswordPolicy,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  PASSWORD_RULE_HINT,
  type PasswordChangeInput,
  type PasswordChangeMode,
  type PasswordChangeResult,
  type PasswordPolicyResult,
  RECOVERY_ACCOUNT_NOTE,
  RESET_CODE_NOTE,
  RESET_CODE_RESEND_LABEL,
  RESET_CODE_RESENT,
  validatePasswordChange,
} from './password-policy'
export { paymentReminderText } from './payment-reminder'
export {
  cedisToPesewas,
  computePettyBalance,
  DEFAULT_PETTY_CASH_POLICY,
  decidePettyReview,
  iouCapReached,
  normalizePettyCashPolicy,
  type PettyBalanceInput,
  type PettyCashPolicy,
  type PettyReviewDecision,
} from './petty-cash-policy'
export {
  APP_LABELS,
  type ApiAnswer,
  appLabel,
  type DeviceDescription,
  describeDevice,
  describeLastActive,
  describeSignedIn,
  deviceCount,
  devicesEnded,
  LAST_ACTIVE_NOTE,
  listLimitNote,
  type OwnSession,
  type OwnSessionList,
  otherSessions,
  ownSessionsForDisplay,
  readOwnSessions,
  readSignOutOthers,
  SESSION_LIST_LIMIT,
  type SessionApp,
  type SignOutOthersConfirmation,
  type SignOutOthersControl,
  type SignOutOthersMessage,
  type SignOutOthersOutcome,
  signOutOthersConfirmation,
  signOutOthersControl,
  signOutOthersMessage,
  signsInToTeamApp,
} from './session-display'
export { type LookupSlugOptions, toLookupSlug } from './slug'
export {
  BULK_SMS_PLACEHOLDERS,
  bracedList,
  FREE_FORM_PLACEHOLDERS,
  fillBulkSms,
  isReminderStageSafe,
  placeholdersFor,
  placeholdersIn,
  previewSms,
  SMS_TEMPLATE_REGISTRY,
  type SmsPlaceholder,
  type SmsTemplateDefinition,
  type SmsTemplateKey,
  textUsesAppointment,
  unfilledPlaceholders,
  unsupportedForBulk,
  unsupportedPlaceholders,
} from './sms-placeholders'
export {
  computeGhanaTax,
  GRA_TAX_RATES,
  reverseGhanaTax,
  type TaxBreakdown,
  type TaxOptions,
} from './tax'
export {
  computeGhanaOvertimeTax,
  computeGhanaPAYE,
  computeGhanaPAYEBands,
  computeGhanaPayrollFromParts,
  computeGhanaPayslip,
  computeSSNIT,
  GHANA_PAYE_2024,
  type OvertimeTaxCategory,
  type PAYEBand,
  type PayrollComputation,
  type PayslipBreakdown,
  QJE_MONTHLY_BASIC_CEILING,
  SSNIT_EMPLOYEE_RATE_2024,
  SSNIT_EMPLOYER_RATE_2024,
  type SSNITBreakdown,
  type TaxBracket,
} from './tax-payroll'
export {
  GUARDIAN_FALLBACK_NAME,
  type TextAudience,
  type TextAudienceInput,
  textAudience,
} from './text-audience'
export {
  chartTeethAsFdi,
  fdiToPalmer,
  fdiToUniversal,
  formatTeeth,
  formatTooth,
  isPermanentFdi,
  isToothNotation,
  TOOTH_NOTATION_LABELS,
  TOOTH_NOTATIONS,
  type ToothNotation,
  universalToFdi,
} from './tooth-notation'
