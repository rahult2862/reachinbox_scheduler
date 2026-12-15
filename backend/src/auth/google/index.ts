import type { GoogleOAuthConfig } from './types';

export { CookieSessionManager, getCookieValue, parseCookieHeader, signSignedPayload, verifySignedPayload } from './cookieSession';
export { buildGoogleAuthorizeUrl, createOAuthChallenge, exchangeGoogleAuthorizationCode, fetchGoogleUserProfile } from './googleOAuthClient';
export { createGoogleAuthModule } from './router';
export type {
  AuthenticatedRequest,
  AuthenticatedUser,
  GoogleAuthModule,
  GoogleOAuthConfig,
  GoogleUserStore,
  UpsertGoogleUserInput,
} from './types';

/**
 * Loads Google OAuth configuration from environment variables.
 */
export function loadGoogleOAuthConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): GoogleOAuthConfig {
  const frontendBaseUrl = env.FRONTEND_URL || 'http://localhost:3000';
  const sessionTtlDays = Number(env.SESSION_TTL_DAYS || '7');

  return {
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: env.GOOGLE_REDIRECT_URI || 'http://localhost:4000/api/v1/auth/google/callback',
    frontendSuccessUrl: env.GOOGLE_AUTH_SUCCESS_URL || `${frontendBaseUrl}/dashboard`,
    frontendFailureUrl: env.GOOGLE_AUTH_FAILURE_URL || `${frontendBaseUrl}/login`,
    sessionSecret: env.SESSION_SECRET || '',
    sessionCookieName: env.SESSION_COOKIE_NAME || 'reachinbox_session',
    sessionTtlMs: Number.isFinite(sessionTtlDays) && sessionTtlDays > 0
      ? sessionTtlDays * 24 * 60 * 60 * 1000
      : undefined,
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : env.NODE_ENV === 'production',
    cookieDomain: env.COOKIE_DOMAIN || undefined,
  };
}
