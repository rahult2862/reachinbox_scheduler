import type { Request, RequestHandler, Router } from 'express';

/**
 * Authenticated user shape returned by GET /api/v1/auth/me and attached to requests.
 */
export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
}

/**
 * Payload sent to the user store when creating or updating a Google-authenticated user.
 */
export interface UpsertGoogleUserInput {
  googleSubject: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

/**
 * Persistence adapter for Google-authenticated users, implemented by Codex's DB layer.
 */
export interface GoogleUserStore {
  upsertByGoogleSubject(input: UpsertGoogleUserInput): Promise<AuthenticatedUser>;
  findById(userId: string): Promise<AuthenticatedUser | null>;
}

/**
 * Configuration required for real Google OAuth 2.0 + signed HTTP-only session cookies.
 */
export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  frontendSuccessUrl: string;
  frontendFailureUrl?: string;
  sessionSecret: string;
  sessionCookieName?: string;
  oauthStateCookieName?: string;
  sessionTtlMs?: number;
  cookieSecure?: boolean;
  cookieDomain?: string;
  sameSite?: 'lax' | 'strict' | 'none';
  requestTimeoutMs?: number;
}

/**
 * Express Request augmented with the resolved authenticated user.
 */
export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

/**
 * Returned bundle from createGoogleAuthModule for mounting in Express and protecting routes.
 */
export interface GoogleAuthModule {
  router: Router;
  requireAuth: RequestHandler;
  optionalAuth: RequestHandler;
  resolveUserFromRequest(req: Request): Promise<AuthenticatedUser | null>;
}
