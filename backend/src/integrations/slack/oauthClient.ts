import type { SlackOAuthConfig } from './types';

const SLACK_AUTHORIZE_URL = 'https://slack.com/oauth/v2/authorize';
const SLACK_OAUTH_ACCESS_URL = 'https://slack.com/api/oauth.v2.access';
const SLACK_AUTH_REVOKE_URL = 'https://slack.com/api/auth.revoke';
const SLACK_POST_MESSAGE_URL = 'https://slack.com/api/chat.postMessage';
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_SCOPES = ['incoming-webhook', 'chat:write'];

export interface SlackOAuthExchangeResult {
  accessToken: string;
  teamId: string;
  workspaceName: string;
  webhookUrl: string | null;
  channelId: string | null;
  channelName: string | null;
}

export interface SlackMessagePayload {
  text: string;
  blocks?: unknown[];
}

export class SlackApiError extends Error {
  readonly slackErrorCode: string;
  readonly isTokenRevoked: boolean;

  constructor(message: string, slackErrorCode: string) {
    super(message);
    this.name = 'SlackApiError';
    this.slackErrorCode = slackErrorCode;
    this.isTokenRevoked =
      slackErrorCode === 'invalid_auth' ||
      slackErrorCode === 'token_revoked' ||
      slackErrorCode === 'account_inactive' ||
      slackErrorCode === 'not_authed';
  }
}

/**
 * Builds the Slack OAuth v2 authorization URL.
 */
export function buildSlackAuthorizeUrl(config: SlackOAuthConfig, state: string): string {
  const scopes = config.scopes && config.scopes.length > 0 ? config.scopes : DEFAULT_SCOPES;
  const url = new URL(SLACK_AUTHORIZE_URL);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('scope', scopes.join(','));
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('state', state);
  return url.toString();
}

/**
 * Exchanges a Slack OAuth authorization code for bot token and incoming webhook details.
 */
export async function exchangeSlackCode(
  config: SlackOAuthConfig,
  code: string,
  fetchFn: typeof fetch = fetch,
): Promise<SlackOAuthExchangeResult> {
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    redirect_uri: config.redirectUri,
  });

  const response = await fetchFn(SLACK_OAUTH_ACCESS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(config.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Slack OAuth token exchange failed with HTTP ${response.status}.`);
  }

  const data = (await response.json()) as {
    ok?: boolean;
    error?: string;
    access_token?: string;
    team?: { id?: string; name?: string };
    incoming_webhook?: { url?: string; channel?: string; channel_id?: string };
  };

  if (!data.ok || !data.access_token || !data.team?.id) {
    throw new SlackApiError(
      `Slack OAuth exchange rejected: ${data.error || 'unknown_error'}`,
      data.error || 'unknown_error',
    );
  }

  return {
    accessToken: data.access_token,
    teamId: data.team.id,
    workspaceName: data.team.name || data.team.id,
    webhookUrl: data.incoming_webhook?.url ?? null,
    channelId: data.incoming_webhook?.channel_id ?? null,
    channelName: data.incoming_webhook?.channel ?? null,
  };
}

/**
 * Best-effort revocation of a Slack bot token during disconnect.
 */
export async function revokeSlackToken(
  botToken: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchFn(SLACK_AUTH_REVOKE_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${botToken}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`Slack auth.revoke failed with HTTP ${response.status}.`);
  }
}

/**
 * Posts a notification message to a Slack Incoming Webhook URL.
 */
export async function postSlackWebhookMessage(
  webhookUrl: string,
  payload: SlackMessagePayload,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchFn(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    if (response.status === 404 || response.status === 410) {
      throw new SlackApiError(`Slack webhook returned HTTP ${response.status}.`, 'token_revoked');
    }
    throw new Error(`Slack webhook delivery failed with HTTP ${response.status}.`);
  }
}

/**
 * Posts a notification message via Slack Web API chat.postMessage.
 */
export async function postSlackBotMessage(
  botToken: string,
  channelId: string,
  payload: SlackMessagePayload,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchFn(SLACK_POST_MESSAGE_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${botToken}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      channel: channelId,
      text: payload.text,
      ...(payload.blocks ? { blocks: payload.blocks } : {}),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`Slack chat.postMessage failed with HTTP ${response.status}.`);
  }

  const data = (await response.json()) as { ok?: boolean; error?: string };
  if (!data.ok) {
    throw new SlackApiError(
      `Slack chat.postMessage error: ${data.error || 'unknown_error'}`,
      data.error || 'unknown_error',
    );
  }
}
