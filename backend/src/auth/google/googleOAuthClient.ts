import crypto from 'node:crypto';
import type { GoogleOAuthConfig } from './types';

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const DEFAULT_TIMEOUT_MS = 10_000;

export interface GoogleTokenResponse {
  access_token: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
  id_token?: string;
}

export interface GoogleUserProfile {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

/**
 * Generates cryptographically random OAuth state and PKCE verifier/challenge pairs.
 */
export function createOAuthChallenge(): {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
} {
  const state = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { state, codeVerifier, codeChallenge };
}

/**
 * Builds the Google OAuth 2.0 authorization URL with PKCE and CSRF state.
 */
export function buildGoogleAuthorizeUrl(
  config: GoogleOAuthConfig,
  state: string,
  codeChallenge: string,
): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

/**
 * Exchanges a Google authorization code for OAuth tokens.
 */
export async function exchangeGoogleAuthorizationCode(
  config: GoogleOAuthConfig,
  code: string,
  codeVerifier: string,
  fetchFn: typeof fetch = fetch,
): Promise<GoogleTokenResponse> {
  const body = new URLSearchParams({
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  });

  const response = await fetchFn(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(config.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Google token exchange failed with HTTP ${response.status}.`);
  }

  const data = (await response.json()) as Partial<GoogleTokenResponse>;
  if (!data.access_token) {
    throw new Error('Google token response did not include an access_token.');
  }
  return data as GoogleTokenResponse;
}

/**
 * Fetches the authenticated user's profile from Google's OIDC userinfo endpoint.
 */
export async function fetchGoogleUserProfile(
  accessToken: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  fetchFn: typeof fetch = fetch,
): Promise<GoogleUserProfile> {
  const response = await fetchFn(GOOGLE_USERINFO_URL, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`Google userinfo request failed with HTTP ${response.status}.`);
  }

  const profile = (await response.json()) as Partial<GoogleUserProfile>;
  if (!profile.sub || !profile.email) {
    throw new Error('Google userinfo response is missing required sub or email fields.');
  }
  if (profile.email_verified === false) {
    throw new Error('Google account email is not verified.');
  }

  return profile as GoogleUserProfile;
}
