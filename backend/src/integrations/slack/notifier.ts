import {
  postSlackBotMessage,
  postSlackWebhookMessage,
  SlackApiError,
  type SlackMessagePayload,
} from './oauthClient';
import type {
  NotifyRateLimitResult,
  RateLimitHitNotification,
  SecretCipher,
  SlackDedupeStore,
  SlackIntegrationStore,
} from './types';

const DEDUPE_TTL_SECONDS = 2 * 60 * 60;

/**
 * Normalizes a Date, epoch-ms number, or ISO/hour string into a fixed UTC hour key (YYYY-MM-DDTHH).
 */
export function formatUtcHourKey(dateOrWindow: Date | string | number): string {
  if (typeof dateOrWindow === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}$/.test(dateOrWindow)) {
    return dateOrWindow;
  }
  const parsed = dateOrWindow instanceof Date ? dateOrWindow : new Date(dateOrWindow);
  if (Number.isNaN(parsed.getTime())) {
    return String(dateOrWindow);
  }
  return parsed.toISOString().slice(0, 13);
}

/**
 * Builds the deterministic deduplication key for sender.rate_limit_hit events.
 */
export function buildRateLimitDedupeKey(senderId: string, utcHourWindow: Date | string | number): string {
  return `slack:rate-limit:${senderId}:${formatUtcHourKey(utcHourWindow)}`;
}

function formatRateLimitSlackPayload(event: RateLimitHitNotification): SlackMessagePayload {
  const hourKey = formatUtcHourKey(event.utcHourWindow);
  const deferredNote = event.deferredToWindow
    ? ` Remaining sends deferred to ${event.deferredToWindow}.`
    : ' Remaining sends deferred to the next available UTC hour window.';

  const text =
    `Rate limit reached for sender ${event.senderEmail} (${event.currentCount}/${event.effectiveHourlyLimit} in UTC hour ${hourKey}).` +
    deferredNote;

  return {
    text,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: 'ReachInbox Sender Hourly Rate Limit Reached',
          emoji: true,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Sender:*\n${event.senderEmail}` },
          { type: 'mrkdwn', text: `*UTC Hour Window:*\n\`${hourKey}:00Z\`` },
          { type: 'mrkdwn', text: `*Usage / Cap:*\n${event.currentCount} / ${event.effectiveHourlyLimit}` },
          {
            type: 'mrkdwn',
            text: `*Next Window:*\n${event.deferredToWindow ? `\`${event.deferredToWindow}\`` : 'Next UTC hour'}`,
          },
        ],
      },
      ...(event.campaignId
        ? [
            {
              type: 'context',
              elements: [{ type: 'mrkdwn', text: `Campaign ID: \`${event.campaignId}\`` }],
            },
          ]
        : []),
    ],
  };
}

/**
 * Sends live Slack notifications when a sender hits its hourly rate limit,
 * deduplicated to at most one notification per sender per UTC hour window.
 */
export function createSlackRateLimitNotifier(deps: {
  store: SlackIntegrationStore;
  cipher: SecretCipher;
  dedupeStore?: SlackDedupeStore;
  defaultChannelId?: string;
  requestTimeoutMs?: number;
  fetchFn?: typeof fetch;
}) {
  const fetchFn = deps.fetchFn ?? fetch;

  return {
    /**
     * Notifies the sender owner's connected Slack workspace once per sender/hour window.
     * Returns gracefully without throwing when Slack is not connected.
     */
    async notifyRateLimitHit(event: RateLimitHitNotification): Promise<NotifyRateLimitResult> {
      // Query fresh on every call so connect/disconnect takes effect immediately without redeploy.
      const integration = await deps.store.findActiveByUserId(event.userId);
      if (!integration || integration.revokedAt !== null) {
        return { sent: false, reason: 'not_connected' };
      }

      const dedupeKey = buildRateLimitDedupeKey(event.senderId, event.utcHourWindow);
      if (deps.dedupeStore) {
        const acquired = await deps.dedupeStore.acquireOnce(dedupeKey, DEDUPE_TTL_SECONDS);
        if (!acquired) {
          return { sent: false, deduplicated: true, reason: 'already_notified' };
        }
      }

      const payload = formatRateLimitSlackPayload(event);

      try {
        if (integration.encryptedWebhookUrl) {
          const webhookUrl = deps.cipher.decrypt(integration.encryptedWebhookUrl);
          await postSlackWebhookMessage(webhookUrl, payload, deps.requestTimeoutMs, fetchFn);
          return { sent: true, channel: integration.channelName ?? 'incoming-webhook' };
        }

        const targetChannel = integration.channelId || deps.defaultChannelId;
        if (!targetChannel) {
          if (deps.dedupeStore?.release) {
            await deps.dedupeStore.release(dedupeKey);
          }
          return { sent: false, reason: 'missing_target' };
        }

        const botToken = deps.cipher.decrypt(integration.encryptedBotToken);
        await postSlackBotMessage(botToken, targetChannel, payload, deps.requestTimeoutMs, fetchFn);
        return { sent: true, channel: integration.channelName ?? targetChannel };
      } catch (err) {
        if (err instanceof SlackApiError && err.isTokenRevoked) {
          return { sent: false, reason: 'token_revoked' };
        }
        // Release dedupe lock on transient delivery failure so outbox retry can resend.
        if (deps.dedupeStore?.release) {
          await deps.dedupeStore.release(dedupeKey).catch(() => undefined);
        }
        throw err;
      }
    },
  };
}
