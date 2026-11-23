// @denel/app-kit — shared headless app shell for the Framada Vite SPAs.
// Everything here is config-injected (app-id, env, paths via factories/props);
// nothing imports app-specific `@/config/*` or hardcodes an app identifier.

// API client
export {
  type ApiClient,
  type ApiClientConfig,
  type ApiRequestOptions,
  type ApiResponse,
  createApiClient,
} from './api/create-api-client'
// Auth (email + password). The password rule itself is `@denel/utils`' (P1-16).
export {
  type AuthConfig,
  type AuthContextValue,
  type ChangePasswordMode,
  createAuth,
  type DenelAuth,
  type User,
} from './auth/create-auth'
// Permissions
export {
  type PermissionsPayload,
  PermissionsProvider,
  usePermissions,
} from './auth/permissions-context'
// What a refused sign-in says (the same sentences in every app built on createAuth)
export {
  SIGN_IN_RATE_LIMITED_MESSAGE,
  SIGN_IN_REFUSED_MESSAGE,
  SIGN_IN_SERVICE_ERROR_MESSAGE,
  type SignInFailure,
  signInErrorMessage,
} from './auth/sign-in-error'
// Components / guards
export { AppErrorBoundary } from './components/app-error-boundary'
// Error reporting
export {
  createErrorReporter,
  type ErrorContext,
  type ErrorReporter,
  type ErrorReporterConfig,
} from './error/create-error-reporter'
export { RouteSkeleton } from './guards/route-skeleton'
