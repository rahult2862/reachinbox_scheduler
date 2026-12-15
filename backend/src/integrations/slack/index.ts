import type { SlackOAuthConfig } from './types';

export { buildRateLimitDedupeKey, createSlackRateLimitNotifier, formatUtcHourKey } from './notifier';
export {
  buildSlackAuthorizeUrl,
  exchangeSlackCode,
  postSlackBotMessage,
  postSlackWebhookMessage,
  revokeSlackToken,
  SlackApiError,
} from './oauthClient';
export { createSlackIntegrationRouter } from './router';
export type {
  NotifyRateLimitResult,
  RateLimitHitNotification,
  SecretCipher,
  SlackDedupeStore,
  SlackIntegrationRecord,
  SlackIntegrationStore,
  SlackOAuthConfig,
  UpsertSlackConnectionInput,
} from './types';

/**
 * Loads Slack OAuth and notification configuration from environment variables.
 */
export function loadSlackConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SlackOAuthConfig {
  const frontendBaseUrl = env.FRONTEND_URL || 'http://localhost:3000';
  const scopes = (env.SLACK_SCOPES || 'incoming-webhook,chat:write')
    .split(',')
    .map((scope) => scope.trim())
    .filter(Boolean);

  return {
    clientId: env.SLACK_CLIENT_ID || '',
    clientSecret: env.SLACK_CLIENT_SECRET || '',
    redirectUri: env.SLACK_REDIRECT_URI || 'http://localhost:4000/api/v1/integrations/slack/callback',
    stateSecret: env.SLACK_STATE_SECRET || env.SESSION_SECRET || '',
    frontendSettingsUrl: env.SLACK_SETTINGS_REDIRECT_URL || `${frontendBaseUrl}/settings`,
    scopes,
    stateCookieName: env.SLACK_STATE_COOKIE_NAME || 'reachinbox_slack_oauth_state',
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : env.NODE_ENV === 'production',
    cookieDomain: env.COOKIE_DOMAIN || undefined,
    defaultChannelId: env.SLACK_DEFAULT_CHANNEL_ID || undefined,
    requestTimeoutMs: Number(env.SLACK_REQUEST_TIMEOUT_MS || '10000'),
  };
}
