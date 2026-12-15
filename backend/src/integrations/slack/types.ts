/**
 * Adapter interface for encrypting/decrypting stored Slack credentials at rest.
 */
export interface SecretCipher {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

/**
 * Stored Slack workspace connection scoped to a single authenticated user.
 */
export interface SlackIntegrationRecord {
  id: string;
  userId: string;
  teamId: string;
  workspaceName: string;
  encryptedBotToken: string;
  encryptedWebhookUrl?: string | null;
  channelId?: string | null;
  channelName?: string | null;
  connectedAt: Date;
  revokedAt: Date | null;
}

/**
 * Input persisted when a user completes Slack OAuth authorization.
 */
export interface UpsertSlackConnectionInput {
  userId: string;
  teamId: string;
  workspaceName: string;
  encryptedBotToken: string;
  encryptedWebhookUrl?: string | null;
  channelId?: string | null;
  channelName?: string | null;
}

/**
 * Persistence adapter for user-scoped Slack integrations, implemented by Codex's DB layer.
 */
export interface SlackIntegrationStore {
  findActiveByUserId(userId: string): Promise<SlackIntegrationRecord | null>;
  upsertConnection(input: UpsertSlackConnectionInput): Promise<SlackIntegrationRecord>;
  disconnectByUserId(userId: string): Promise<void>;
}

/**
 * Distributed deduplication store (e.g., Redis SET NX EX) ensuring at most one Slack
 * notification per sender and UTC hour window.
 */
export interface SlackDedupeStore {
  acquireOnce(key: string, ttlSeconds: number): Promise<boolean>;
  release?(key: string): Promise<void>;
}

/**
 * Configuration for Slack OAuth v2 connect/callback/disconnect and messaging.
 */
export interface SlackOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  stateSecret: string;
  frontendSettingsUrl: string;
  scopes?: string[];
  stateCookieName?: string;
  cookieSecure?: boolean;
  cookieDomain?: string;
  defaultChannelId?: string;
  requestTimeoutMs?: number;
}

/**
 * Domain event payload emitted when a sender hits its hourly rate limit.
 */
export interface RateLimitHitNotification {
  userId: string;
  senderId: string;
  senderEmail: string;
  utcHourWindow: Date | string | number;
  effectiveHourlyLimit: number;
  currentCount: number;
  deferredToWindow?: string;
  campaignId?: string;
}

/**
 * Outcome returned by SlackRateLimitNotifier.notifyRateLimitHit.
 */
export interface NotifyRateLimitResult {
  sent: boolean;
  deduplicated?: boolean;
  reason?: 'not_connected' | 'already_notified' | 'missing_target' | 'token_revoked';
  channel?: string;
}
