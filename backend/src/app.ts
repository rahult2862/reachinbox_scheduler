import crypto from 'node:crypto';
import 'express-async-errors';
import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import { createGoogleAuthModule, loadGoogleOAuthConfigFromEnv } from './auth/google';
import { createEtherealService, loadEtherealConfigFromEnv } from './integrations/ethereal';
import { createElasticsearchService, loadElasticsearchConfigFromEnv } from './integrations/elasticsearch';
import { createSlackIntegrationRouter, createSlackRateLimitNotifier, loadSlackConfigFromEnv } from './integrations/slack';
import type { EmailSearchStatus } from './integrations/elasticsearch/types';
import type { RateLimitHitNotification } from './integrations/slack/types';
import { createQueueDashboard } from './queue-dashboard';
import { createEmailQueue, redisConnectionFromEnv } from './queue/emailQueue';
import { RedisSenderRateLimiter } from './rate-limit/RedisSenderRateLimiter';
import { createEtherealEmailTransport } from './workers/etherealEmailTransport';
import { emailWorkerConfigFromEnv, createEmailWorker } from './workers/emailWorker';
import { PostgresStore } from './db/store';
import { AesGcmSecretCipher } from './security/secretCipher';
import type { Pool } from 'pg';
import type Redis from 'ioredis';

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export interface AppDependencies {
  pool: Pool;
  redis: Redis;
  cipher: AesGcmSecretCipher;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export function createApp(deps: AppDependencies) {
  const logger = deps.logger ?? console;
  const store = new PostgresStore(deps.pool);
  const env = process.env;
  const maxSenderHourlyLimit = positiveEnv('DEFAULT_SENDER_HOURLY_LIMIT', 100);
  const maxRecipients = positiveEnv('MAX_CAMPAIGN_RECIPIENTS', 5000);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY === 'true' ? 1 : false);
  app.use(express.json({ limit: '1mb' }));

  const auth = createGoogleAuthModule({ config: loadGoogleOAuthConfigFromEnv(env), userStore: store });
  app.use('/api/v1/auth', auth.router);

  const ethereal = createEtherealService({ cipher: deps.cipher, config: loadEtherealConfigFromEnv(env) });
  const elastic = createElasticsearchService({ config: loadElasticsearchConfigFromEnv(env) });
  const queue = createEmailQueue(redisConnectionFromEnv(env));
  const redisLimiter = new RedisSenderRateLimiter(deps.redis);
  const worker = createEmailWorker(
    redisConnectionFromEnv(env), store, createEtherealEmailTransport({ senders: store, ethereal }),
    emailWorkerConfigFromEnv(env),
  );

  app.get('/api/v1/health', async (_req, res) => {
    const [postgres, redis, elasticsearch] = await Promise.all([
      deps.pool.query('SELECT 1').then(() => true).catch(() => false),
      deps.redis.ping().then((value) => value === 'PONG').catch(() => false),
      elastic.checkHealth().then((value) => value.ok).catch(() => false),
    ]);
    const ready = postgres && redis;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ok' : 'degraded',
      dependencies: { postgres: postgres ? 'ok' : 'down', redis: redis ? 'ok' : 'down', elasticsearch: elasticsearch ? 'ok' : 'down' },
    });
  });

  const api = express.Router();
  api.use(auth.requireAuth);
  api.get('/senders', async (req, res) => {
    res.json({ items: await store.listSenders(userId(req)) });
  });
  api.post('/senders', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const fromName = stringField(body.fromName, 'fromName', 120);
    const fromEmail = stringField(body.fromEmail, 'fromEmail', 320).toLowerCase();
    const smtpHost = stringField(body.smtpHost, 'smtpHost', 255).toLowerCase();
    const smtpPort = Number(body.smtpPort);
    const smtpUsername = stringField(body.smtpUsername, 'smtpUsername', 320);
    const smtpPassword = stringField(body.smtpPassword, 'smtpPassword', 1000);
    if (!EMAIL_RE.test(fromEmail)) throw httpError(400, 'INVALID_EMAIL', 'Enter a valid sender email address.');
    if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) throw httpError(400, 'INVALID_PORT', 'SMTP port must be from 1 to 65535.');
    const sender = await store.createSender(userId(req), {
      fromName, fromEmail, smtpHost, smtpPort, smtpUsername, smtpPasswordEncrypted: deps.cipher.encrypt(smtpPassword),
    });
    res.status(201).json({ sender });
  });
  api.post('/senders/:senderId/test', async (req, res) => {
    const sender = await store.getSenderById(req.params.senderId, userId(req));
    if (!sender) throw httpError(404, 'SENDER_NOT_FOUND', 'Sender not found.');
    res.json(await ethereal.verifySender(sender));
  });

  api.post('/campaigns', async (req, res) => {
    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey || idempotencyKey.length > 200) throw httpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Provide an Idempotency-Key header.');
    const body = req.body as Record<string, unknown>;
    const senderId = stringField(body.senderId, 'senderId', 100);
    const subject = stringField(body.subject, 'subject', 500);
    const messageBody = stringField(body.body, 'body', 100_000);
    const startAt = stringField(body.startAt, 'startAt', 64);
    const start = new Date(startAt);
    if (Number.isNaN(start.getTime())) throw httpError(400, 'INVALID_START_TIME', 'startAt must be a valid ISO timestamp.');
    const recipientsInput = body.recipients;
    if (!Array.isArray(recipientsInput) || recipientsInput.length < 1 || recipientsInput.length > maxRecipients) {
      throw httpError(400, 'INVALID_RECIPIENTS', `Provide between 1 and ${maxRecipients} recipients.`);
    }
    const recipients = recipientsInput.map((value) => {
      if (typeof value !== 'string') throw httpError(400, 'INVALID_RECIPIENT', 'Every recipient must be an email address.');
      return value.trim().toLowerCase();
    });
    if (recipients.some((email) => !EMAIL_RE.test(email))) throw httpError(400, 'INVALID_RECIPIENT', 'One or more recipient email addresses are invalid.');
    if (new Set(recipients).size !== recipients.length) throw httpError(400, 'DUPLICATE_RECIPIENTS', 'Recipient addresses must be unique.');
    const delay = Number(body.delayBetweenEmailsMs);
    const hourlyLimit = Number(body.hourlyLimit);
    if (!Number.isSafeInteger(delay) || delay < 0 || delay > 86_400_000) throw httpError(400, 'INVALID_DELAY', 'Delay must be an integer between zero and one day.');
    if (!Number.isSafeInteger(hourlyLimit) || hourlyLimit < 1 || hourlyLimit > 100_000) throw httpError(400, 'INVALID_HOURLY_LIMIT', 'Hourly limit must be a positive integer.');
    const result = await store.scheduleCampaign(userId(req), idempotencyKey, {
      senderId, subject, body: messageBody, recipients, startAt: start.toISOString(),
      delayBetweenEmailsMs: delay, hourlyLimit,
    }, maxSenderHourlyLimit);
    res.status(202).json(result);
  });

  api.get('/emails', async (req, res) => {
    const statusParam = typeof req.query.status === 'string' ? req.query.status : undefined;
    const allowed: EmailSearchStatus[] = ['scheduled', 'sending', 'sent', 'failed', 'cancelled'];
    if (statusParam && !allowed.includes(statusParam as EmailSearchStatus)) throw httpError(400, 'INVALID_STATUS', 'Unknown email status.');
    const page = parsePage(req.query.page, 1);
    const pageSize = Math.min(parsePage(req.query.pageSize, 25), 100);
    const query = typeof req.query.query === 'string' ? req.query.query.trim() : '';
    const filters = {
      userId: userId(req), status: statusParam as EmailSearchStatus | undefined,
      senderId: stringQuery(req.query.senderId), campaignId: stringQuery(req.query.campaignId), page, pageSize,
    };
    if (!query) {
      res.json(await store.listEmails(filters));
      return;
    }
    const result = await elastic.searchEmails({ ...filters, query });
    const items = await store.listEmailsByIds(filters.userId, result.emailIds);
    res.json({ items, page: result.page, pageSize: result.pageSize, total: result.total });
  });
  api.get('/emails/:emailId', async (req, res) => {
    const email = await store.getEmail(userId(req), req.params.emailId);
    if (!email) throw httpError(404, 'EMAIL_NOT_FOUND', 'Email not found.');
    res.json(email);
  });

  const slackConfig = loadSlackConfigFromEnv(env);
  if (slackConfig.clientId && slackConfig.clientSecret && slackConfig.stateSecret) {
    app.use('/api/v1/integrations/slack', createSlackIntegrationRouter({
      config: slackConfig, store, cipher: deps.cipher, requireAuth: auth.requireAuth,
    }));
  } else {
    const slackStatus = express.Router();
    slackStatus.use(auth.requireAuth);
    slackStatus.get('/status', (_req, res) => res.json({ connected: false }));
    slackStatus.get('/connect', (_req, res) => res.status(503).json({ error: { code: 'SLACK_NOT_CONFIGURED', message: 'Configure Slack OAuth credentials to connect a workspace.' } }));
    slackStatus.delete('/', (_req, res) => res.status(204).send());
    app.use('/api/v1/integrations/slack', slackStatus);
  }

  app.use('/api/v1', api);
  const dashboard = createQueueDashboard({ queues: [queue], authenticate: auth.requireAuth, readOnlyMode: true });
  app.use(dashboard.basePath, dashboard.router);
  app.use(apiErrorHandler);

  const notifier = createSlackRateLimitNotifier({
    store, cipher: deps.cipher,
    dedupeStore: {
      acquireOnce: async (key, ttl) => (await deps.redis.set(key, '1', 'EX', ttl, 'NX')) === 'OK',
      release: async (key) => { await deps.redis.del(key); },
    },
    defaultChannelId: slackConfig.defaultChannelId,
  });

  const scheduleAbort = new AbortController();
  const sideEffectAbort = new AbortController();
  const scheduleLoop = import('./queue/outboxDispatcher').then(({ runOutboxDispatcher }) => runOutboxDispatcher({
    queue, repository: store, limiter: redisLimiter,
    options: {
      minSenderSpacingMs: positiveEnv('MIN_SENDER_SPACING_MS', 2000),
      defaultSenderHourlyLimit: maxSenderHourlyLimit,
      onError: (error) => logger.error('Schedule dispatcher error', error),
    },
  }, scheduleAbort.signal));

  const sideEffectLoop = runSideEffectLoop({ store, elastic, notifier, signal: sideEffectAbort.signal, logger });

  return {
    app,
    async close() {
      scheduleAbort.abort(); sideEffectAbort.abort();
      await Promise.allSettled([worker.close(), queue.close(), scheduleLoop, sideEffectLoop, ethereal.closeAll(), elastic.close()]);
    },
  };
}

async function runSideEffectLoop(deps: {
  store: PostgresStore; elastic: ReturnType<typeof createElasticsearchService>;
  notifier: ReturnType<typeof createSlackRateLimitNotifier>; signal: AbortSignal;
  logger: Pick<Console, 'info' | 'warn' | 'error'>;
}) {
  while (!deps.signal.aborted) {
    const events = await deps.store.claimSideEffects().catch((error) => {
      deps.logger.error('Could not claim side-effect outbox events', error); return [];
    });
    if (!events.length) { await new Promise((resolve) => setTimeout(resolve, 700)); continue; }
    for (const event of events) {
      if (deps.signal.aborted) break;
      try {
        if (event.event_type === 'email.index') {
          const document = await deps.store.indexDocument(String(event.payload.emailId));
          if (document) await deps.elastic.upsertEmail(document);
        } else if (event.event_type === 'sender.rate_limit_hit') {
          await deps.notifier.notifyRateLimitHit(event.payload as unknown as RateLimitHitNotification);
        }
        await deps.store.finishSideEffect(event.id);
      } catch (error) {
        deps.logger.error('Side-effect outbox event failed', error);
        await deps.store.retrySideEffect(event.id, error instanceof Error ? error.message : 'Side-effect delivery failed');
      }
    }
  }
}

function userId(req: Request): string {
  const user = (req as Request & { user?: { id: string } }).user;
  if (!user?.id) throw httpError(401, 'UNAUTHORIZED', 'Authentication required.');
  return user.id;
}

function stringField(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw httpError(400, 'INVALID_FIELD', `${field} is required and must be at most ${max} characters.`);
  }
  return value.trim();
}

function stringQuery(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parsePage(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw httpError(400, 'INVALID_PAGE', 'Page values must be positive integers.');
  return Math.min(parsed, 1_000_000);
}

function positiveEnv(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer.`);
  return value;
}

function httpError(statusCode: number, code: string, message: string) {
  return Object.assign(new Error(message), { statusCode, code });
}

export const apiErrorHandler: ErrorRequestHandler = (error, _req, res: Response, _next) => {
  const statusCode = Number((error as { statusCode?: number })?.statusCode) || 500;
  const code = String((error as { code?: string })?.code || (statusCode === 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED'));
  const message = statusCode === 500 ? 'An unexpected error occurred.' : (error instanceof Error ? error.message : 'Request failed.');
  if (statusCode >= 500) console.error('API request failed', error);
  res.status(statusCode).json({ error: { code, message } });
};
