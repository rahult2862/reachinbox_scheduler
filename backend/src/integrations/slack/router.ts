import crypto from 'node:crypto';
import { Router, type CookieOptions, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import {
  getCookieValue,
  signSignedPayload,
  verifySignedPayload,
} from '../../auth/google/cookieSession';
import { buildSlackAuthorizeUrl, exchangeSlackCode, revokeSlackToken } from './oauthClient';
import type { SecretCipher, SlackIntegrationStore, SlackOAuthConfig } from './types';

interface SlackStateCookiePayload {
  nonce: string;
  userId: string;
  exp: number;
}

const DEFAULT_STATE_COOKIE = 'reachinbox_slack_oauth_state';
const STATE_TTL_MS = 10 * 60 * 1000;

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function buildSettingsRedirect(baseUrl: string, params: Record<string, string>): string {
  const url = new URL(baseUrl);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function validateSlackConfig(config: SlackOAuthConfig): void {
  const required: Array<[keyof SlackOAuthConfig, string | undefined]> = [
    ['clientId', config.clientId],
    ['clientSecret', config.clientSecret],
    ['redirectUri', config.redirectUri],
    ['stateSecret', config.stateSecret],
    ['frontendSettingsUrl', config.frontendSettingsUrl],
  ];
  for (const [field, value] of required) {
    if (!value || !value.trim()) {
      throw new Error(`SlackOAuthConfig.${field} is required.`);
    }
  }
}

/**
 * Builds the Express router for Slack OAuth connect, callback, status, and disconnect.
 */
export function createSlackIntegrationRouter(deps: {
  config: SlackOAuthConfig;
  store: SlackIntegrationStore;
  cipher: SecretCipher;
  requireAuth: RequestHandler;
  getAuthenticatedUserId?: (req: Request, res: Response) => string | null;
  fetchFn?: typeof fetch;
}): Router {
  validateSlackConfig(deps.config);

  const router = Router();
  const fetchFn = deps.fetchFn ?? fetch;
  const stateCookieName = deps.config.stateCookieName ?? DEFAULT_STATE_COOKIE;
  const cookieOptions: CookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: deps.config.cookieSecure ?? process.env.NODE_ENV === 'production',
    path: '/',
    ...(deps.config.cookieDomain ? { domain: deps.config.cookieDomain } : {}),
  };

  const resolveUserId = (req: Request, res: Response): string | null => {
    if (deps.getAuthenticatedUserId) {
      return deps.getAuthenticatedUserId(req, res);
    }
    const reqUser = (req as Request & { user?: { id?: string } }).user;
    if (reqUser?.id) {
      return reqUser.id;
    }
    const localsUser = (res.locals as { user?: { id?: string } }).user;
    return localsUser?.id ?? null;
  };

  router.use(deps.requireAuth);

  router.get('/status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = resolveUserId(req, res);
      if (!userId) {
        res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
        return;
      }

      const active = await deps.store.findActiveByUserId(userId);
      if (!active || active.revokedAt !== null) {
        res.json({ connected: false });
        return;
      }

      res.json({
        connected: true,
        workspaceName: active.workspaceName,
        ...(active.channelName ? { channelName: active.channelName } : {}),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/connect', (req: Request, res: Response) => {
    const userId = resolveUserId(req, res);
    if (!userId) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
      return;
    }

    const nonce = crypto.randomBytes(24).toString('base64url');
    const signedState = signSignedPayload<SlackStateCookiePayload>(
      { nonce, userId, exp: Date.now() + STATE_TTL_MS },
      deps.config.stateSecret,
    );

    res.cookie(stateCookieName, signedState, {
      ...cookieOptions,
      maxAge: STATE_TTL_MS,
    });

    res.redirect(buildSlackAuthorizeUrl(deps.config, nonce));
  });

  router.get('/callback', async (req: Request, res: Response) => {
    const userId = resolveUserId(req, res);
    const rawCookie = getCookieValue(req, stateCookieName);
    res.clearCookie(stateCookieName, cookieOptions);

    if (!userId) {
      res.redirect(buildSettingsRedirect(deps.config.frontendSettingsUrl, { slack: 'error', reason: 'unauthenticated' }));
      return;
    }

    const providerError = typeof req.query.error === 'string' ? req.query.error : null;
    if (providerError) {
      res.redirect(buildSettingsRedirect(deps.config.frontendSettingsUrl, { slack: 'error', reason: providerError }));
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const parsedCookie = rawCookie
      ? verifySignedPayload<SlackStateCookiePayload>(rawCookie, deps.config.stateSecret)
      : null;

    if (
      !parsedCookie ||
      !code ||
      !state ||
      parsedCookie.userId !== userId ||
      !constantTimeEquals(state, parsedCookie.nonce)
    ) {
      res.redirect(buildSettingsRedirect(deps.config.frontendSettingsUrl, { slack: 'error', reason: 'invalid_state' }));
      return;
    }

    try {
      const exchanged = await exchangeSlackCode(deps.config, code, fetchFn);
      await deps.store.upsertConnection({
        userId,
        teamId: exchanged.teamId,
        workspaceName: exchanged.workspaceName,
        encryptedBotToken: deps.cipher.encrypt(exchanged.accessToken),
        encryptedWebhookUrl: exchanged.webhookUrl ? deps.cipher.encrypt(exchanged.webhookUrl) : null,
        channelId: exchanged.channelId,
        channelName: exchanged.channelName,
      });

      res.redirect(buildSettingsRedirect(deps.config.frontendSettingsUrl, { slack: 'connected' }));
    } catch {
      res.redirect(buildSettingsRedirect(deps.config.frontendSettingsUrl, { slack: 'error', reason: 'exchange_failed' }));
    }
  });

  router.delete('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = resolveUserId(req, res);
      if (!userId) {
        res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
        return;
      }

      const active = await deps.store.findActiveByUserId(userId);
      if (active && active.revokedAt === null) {
        try {
          const token = deps.cipher.decrypt(active.encryptedBotToken);
          await revokeSlackToken(token, deps.config.requestTimeoutMs, fetchFn);
        } catch {
          // Best-effort token revocation; local disconnect must still succeed.
        }
      }

      await deps.store.disconnectByUserId(userId);
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  });

  return router;
}
