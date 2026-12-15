import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { CookieSessionManager } from './cookieSession';
import {
  buildGoogleAuthorizeUrl,
  createOAuthChallenge,
  exchangeGoogleAuthorizationCode,
  fetchGoogleUserProfile,
} from './googleOAuthClient';
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
  GoogleAuthModule,
  GoogleOAuthConfig,
  GoogleUserStore,
} from './types';

function sendUnauthorized(res: Response): void {
  res.status(401).json({
    error: {
      code: 'UNAUTHORIZED',
      message: 'Authentication required',
    },
  });
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function buildFailureRedirectUrl(config: GoogleOAuthConfig, reason: string): string {
  const baseUrl = config.frontendFailureUrl ?? config.frontendSuccessUrl;
  const url = new URL(baseUrl);
  url.searchParams.set('authError', reason);
  return url.toString();
}

function validateOAuthConfig(config: GoogleOAuthConfig): void {
  const required: Array<[keyof GoogleOAuthConfig, string | undefined]> = [
    ['clientId', config.clientId],
    ['clientSecret', config.clientSecret],
    ['redirectUri', config.redirectUri],
    ['frontendSuccessUrl', config.frontendSuccessUrl],
    ['sessionSecret', config.sessionSecret],
  ];
  for (const [field, value] of required) {
    if (!value || !value.trim()) {
      throw new Error(`GoogleOAuthConfig.${field} is required.`);
    }
  }
}

/**
 * Builds the Google OAuth Express router and session authentication middleware.
 */
export function createGoogleAuthModule(deps: {
  config: GoogleOAuthConfig;
  userStore: GoogleUserStore;
  fetchFn?: typeof fetch;
}): GoogleAuthModule {
  validateOAuthConfig(deps.config);

  const sessionManager = new CookieSessionManager(deps.config);
  const fetchFn = deps.fetchFn ?? fetch;
  const router = Router();

  const resolveUserFromRequest = async (req: Request): Promise<AuthenticatedUser | null> => {
    const session = sessionManager.readSession(req);
    if (!session) {
      return null;
    }
    return deps.userStore.findById(session.userId);
  };

  const requireAuth: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await resolveUserFromRequest(req);
      if (!user) {
        sendUnauthorized(res);
        return;
      }
      (req as AuthenticatedRequest).user = user;
      res.locals.user = user;
      next();
    } catch (err) {
      next(err);
    }
  };

  const optionalAuth: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await resolveUserFromRequest(req);
      if (user) {
        (req as AuthenticatedRequest).user = user;
        res.locals.user = user;
      }
      next();
    } catch (err) {
      next(err);
    }
  };

  router.get('/google', (_req: Request, res: Response) => {
    const { state, codeVerifier, codeChallenge } = createOAuthChallenge();
    sessionManager.issueOAuthStateCookie(res, state, codeVerifier);
    res.redirect(buildGoogleAuthorizeUrl(deps.config, state, codeChallenge));
  });

  router.get('/google/callback', async (req: Request, res: Response) => {
    const oauthState = sessionManager.consumeOAuthStateCookie(req, res);
    const providerError = typeof req.query.error === 'string' ? req.query.error : null;
    if (providerError) {
      res.redirect(buildFailureRedirectUrl(deps.config, providerError));
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';

    if (!oauthState || !code || !state || !constantTimeEquals(state, oauthState.state)) {
      res.redirect(buildFailureRedirectUrl(deps.config, 'invalid_oauth_state'));
      return;
    }

    try {
      const tokens = await exchangeGoogleAuthorizationCode(
        deps.config,
        code,
        oauthState.codeVerifier,
        fetchFn,
      );
      const profile = await fetchGoogleUserProfile(
        tokens.access_token,
        deps.config.requestTimeoutMs,
        fetchFn,
      );

      const user = await deps.userStore.upsertByGoogleSubject({
        googleSubject: profile.sub,
        email: profile.email.toLowerCase(),
        name: profile.name?.trim() || profile.email,
        avatarUrl: profile.picture ?? null,
      });

      sessionManager.issueSessionCookie(res, user.id);
      res.redirect(deps.config.frontendSuccessUrl);
    } catch {
      res.redirect(buildFailureRedirectUrl(deps.config, 'oauth_exchange_failed'));
    }
  });

  router.get('/me', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await resolveUserFromRequest(req);
      if (!user) {
        sendUnauthorized(res);
        return;
      }
      res.json({ user });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', (_req: Request, res: Response) => {
    sessionManager.clearSessionCookie(res);
    res.status(204).send();
  });

  return {
    router,
    requireAuth,
    optionalAuth,
    resolveUserFromRequest,
  };
}
