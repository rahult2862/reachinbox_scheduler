import crypto from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';
import type { GoogleOAuthConfig } from './types';

export interface SessionTokenPayload {
  userId: string;
  iat: number;
  exp: number;
  jti: string;
}

export interface OAuthStateCookiePayload {
  state: string;
  codeVerifier: string;
  exp: number;
}

const DEFAULT_SESSION_COOKIE = 'reachinbox_session';
const DEFAULT_OAUTH_STATE_COOKIE = 'reachinbox_google_oauth_state';
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/**
 * Encodes a JSON-serializable payload with an HMAC-SHA256 signature.
 */
export function signSignedPayload<T extends object>(payload: T, secret: string): string {
  if (!secret) {
    throw new Error('SESSION_SECRET must be configured and non-empty.');
  }
  const encodedBody = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(encodedBody).digest('base64url');
  return `${encodedBody}.${signature}`;
}

/**
 * Verifies an HMAC-SHA256 signed payload using constant-time comparison.
 */
export function verifySignedPayload<T extends { exp?: number }>(
  token: string,
  secret: string,
  nowMs: number = Date.now(),
): T | null {
  if (!secret || !token) {
    return null;
  }

  const separatorIndex = token.indexOf('.');
  if (separatorIndex <= 0 || separatorIndex === token.length - 1) {
    return null;
  }

  const encodedBody = token.slice(0, separatorIndex);
  const providedSig = token.slice(separatorIndex + 1);
  const expectedSig = crypto.createHmac('sha256', secret).update(encodedBody).digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedBody, 'base64url').toString('utf8')) as T;
    if (typeof parsed.exp === 'number' && nowMs >= parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Parses the HTTP Cookie header without requiring cookie-parser middleware.
 */
export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) {
    return {};
  }

  const cookies: Record<string, string> = {};
  for (const segment of cookieHeader.split(';')) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = segment.slice(0, eqIndex).trim();
    const rawValue = segment.slice(eqIndex + 1).trim();
    if (!name) {
      continue;
    }
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

/**
 * Reads a named cookie from Express req.cookies (if populated) or raw Cookie header.
 */
export function getCookieValue(req: Request, cookieName: string): string | undefined {
  const parsedCookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  if (parsedCookies && typeof parsedCookies[cookieName] === 'string') {
    return parsedCookies[cookieName] as string;
  }
  return parseCookieHeader(req.headers.cookie)[cookieName];
}

/**
 * Manages signed HTTP-only session and OAuth state cookies.
 */
export class CookieSessionManager {
  private readonly sessionCookieName: string;
  private readonly oauthStateCookieName: string;
  private readonly sessionTtlMs: number;
  private readonly baseCookieOptions: CookieOptions;

  constructor(private readonly config: GoogleOAuthConfig) {
    if (!config.sessionSecret || config.sessionSecret.length < 16) {
      throw new Error('GoogleOAuthConfig.sessionSecret must be at least 16 characters.');
    }
    this.sessionCookieName = config.sessionCookieName ?? DEFAULT_SESSION_COOKIE;
    this.oauthStateCookieName = config.oauthStateCookieName ?? DEFAULT_OAUTH_STATE_COOKIE;
    this.sessionTtlMs = config.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.baseCookieOptions = {
      httpOnly: true,
      sameSite: config.sameSite ?? 'lax',
      secure: config.cookieSecure ?? process.env.NODE_ENV === 'production',
      path: '/',
      ...(config.cookieDomain ? { domain: config.cookieDomain } : {}),
    };
  }

  /**
   * Issues a signed HTTP-only session cookie for the authenticated user.
   */
  issueSessionCookie(res: Response, userId: string): void {
    const now = Date.now();
    const payload: SessionTokenPayload = {
      userId,
      iat: now,
      exp: now + this.sessionTtlMs,
      jti: crypto.randomUUID(),
    };
    const token = signSignedPayload(payload, this.config.sessionSecret);
    res.cookie(this.sessionCookieName, token, {
      ...this.baseCookieOptions,
      maxAge: this.sessionTtlMs,
    });
  }

  /**
   * Clears the session cookie with matching cookie attributes.
   */
  clearSessionCookie(res: Response): void {
    res.clearCookie(this.sessionCookieName, this.baseCookieOptions);
  }

  /**
   * Extracts and verifies the session token from the incoming request.
   */
  readSession(req: Request): SessionTokenPayload | null {
    const rawToken = getCookieValue(req, this.sessionCookieName);
    if (!rawToken) {
      return null;
    }
    const payload = verifySignedPayload<SessionTokenPayload>(rawToken, this.config.sessionSecret);
    if (!payload || typeof payload.userId !== 'string' || !payload.userId) {
      return null;
    }
    return payload;
  }

  /**
   * Issues a short-lived signed cookie binding the OAuth CSRF state and PKCE verifier.
   */
  issueOAuthStateCookie(res: Response, state: string, codeVerifier: string): void {
    const payload: OAuthStateCookiePayload = {
      state,
      codeVerifier,
      exp: Date.now() + OAUTH_STATE_TTL_MS,
    };
    const token = signSignedPayload(payload, this.config.sessionSecret);
    res.cookie(this.oauthStateCookieName, token, {
      ...this.baseCookieOptions,
      maxAge: OAUTH_STATE_TTL_MS,
    });
  }

  /**
   * Reads, clears, and verifies the OAuth state cookie.
   */
  consumeOAuthStateCookie(req: Request, res: Response): OAuthStateCookiePayload | null {
    const rawToken = getCookieValue(req, this.oauthStateCookieName);
    res.clearCookie(this.oauthStateCookieName, this.baseCookieOptions);
    if (!rawToken) {
      return null;
    }
    const payload = verifySignedPayload<OAuthStateCookiePayload>(rawToken, this.config.sessionSecret);
    if (!payload || typeof payload.state !== 'string' || typeof payload.codeVerifier !== 'string') {
      return null;
    }
    return payload;
  }
}
