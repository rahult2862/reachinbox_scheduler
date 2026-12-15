import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { GoogleUserStore, UpsertGoogleUserInput } from '../auth/google/types';
import type { EtherealSenderConfig } from '../integrations/ethereal/types';
import type { EmailIndexDocument, EmailSearchStatus } from '../integrations/elasticsearch/types';
import type { SlackIntegrationRecord, SlackIntegrationStore, UpsertSlackConnectionInput } from '../integrations/slack/types';
import type { SendEmailJobData, ScheduleOutboxEvent } from '../queue/types';
import type { DeliverySenderRepository } from '../workers/etherealEmailTransport';
import type { EmailMessageRepository, SendClaimResult } from '../workers/emailWorker';
import type { ScheduleOutboxRepository } from '../queue/outboxDispatcher';

type EmailStatus = 'scheduled' | 'sending' | 'sent' | 'failed' | 'cancelled';

export interface ScheduleInput {
  senderId: string;
  subject: string;
  body: string;
  recipients: string[];
  startAt: string;
  delayBetweenEmailsMs: number;
  hourlyLimit: number;
}

export interface EmailListFilters {
  userId: string;
  status?: EmailStatus;
  senderId?: string;
  campaignId?: string;
  page: number;
  pageSize: number;
}

interface EmailRow {
  id: string;
  campaign_id: string;
  recipient: string;
  subject: string;
  sender_id: string;
  sender_email: string;
  status: EmailStatus;
  requested_at: Date;
  scheduled_at: Date;
  sent_at: Date | null;
  attempt_count: number;
  last_error: string | null;
}

const EMAIL_SELECT = `SELECT e.id, e.campaign_id, e.recipient, e.subject, e.sender_id,
  s.from_email AS sender_email, e.status, e.requested_at, e.scheduled_at, e.sent_at,
  e.attempt_count, e.last_error FROM email_messages e
  JOIN senders s ON s.id=e.sender_id`;

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function publicEmail(row: EmailRow) {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    recipient: row.recipient,
    subject: row.subject,
    senderId: row.sender_id,
    senderEmail: row.sender_email,
    status: row.status,
    requestedAt: toIso(row.requested_at),
    scheduledAt: toIso(row.scheduled_at),
    sentAt: toIso(row.sent_at),
    attemptCount: row.attempt_count,
    lastError: row.last_error,
  };
}

export class PostgresStore implements GoogleUserStore, SlackIntegrationStore, DeliverySenderRepository,
  EmailMessageRepository, ScheduleOutboxRepository {
  constructor(readonly pool: Pool) {}

  async query<T extends object = Record<string, unknown>>(sql: string, params: unknown[] = []) {
    return this.pool.query<T>(sql, params);
  }

  async upsertByGoogleSubject(input: UpsertGoogleUserInput) {
    const result = await this.pool.query(
      `INSERT INTO users(google_subject,email,name,avatar_url) VALUES($1,$2,$3,$4)
       ON CONFLICT(google_subject) DO UPDATE SET email=EXCLUDED.email,name=EXCLUDED.name,
       avatar_url=EXCLUDED.avatar_url,updated_at=now()
       RETURNING id,name,email,avatar_url`,
      [input.googleSubject, input.email, input.name, input.avatarUrl],
    );
    const row = result.rows[0];
    return { id: row.id, name: row.name, email: row.email, avatarUrl: row.avatar_url };
  }

  async findById(userId: string) {
    const result = await this.pool.query('SELECT id,name,email,avatar_url FROM users WHERE id=$1', [userId]);
    const row = result.rows[0];
    return row ? { id: row.id, name: row.name, email: row.email, avatarUrl: row.avatar_url } : null;
  }

  async createSender(userId: string, input: {
    fromName: string; fromEmail: string; smtpHost: string; smtpPort: number;
    smtpUsername: string; smtpPasswordEncrypted: string;
  }) {
    const result = await this.pool.query(
      `INSERT INTO senders(user_id,from_name,from_email,smtp_host,smtp_port,smtp_username,smtp_password_encrypted)
       VALUES($1,$2,$3,$4,$5,$6,$7)
       RETURNING id,from_name,from_email,smtp_host,smtp_port,smtp_username,active,created_at`,
      [userId, input.fromName, input.fromEmail, input.smtpHost, input.smtpPort, input.smtpUsername, input.smtpPasswordEncrypted],
    );
    return this.publicSender(result.rows[0]);
  }

  async listSenders(userId: string) {
    const result = await this.pool.query(
      `SELECT id,from_name,from_email,smtp_host,smtp_port,smtp_username,active,created_at
       FROM senders WHERE user_id=$1 ORDER BY created_at DESC`, [userId],
    );
    return result.rows.map((row) => this.publicSender(row));
  }

  async getSenderForDelivery(senderId: string, userId: string): Promise<EtherealSenderConfig | null> {
    const result = await this.pool.query(
      `SELECT id,from_name,from_email,smtp_host,smtp_port,smtp_username,smtp_password_encrypted,active
       FROM senders WHERE id=$1 AND user_id=$2`, [senderId, userId],
    );
    const row = result.rows[0];
    return row ? {
      id: row.id, fromName: row.from_name, fromEmail: row.from_email, smtpHost: row.smtp_host,
      smtpPort: row.smtp_port, smtpUsername: row.smtp_username,
      smtpPasswordEncrypted: row.smtp_password_encrypted, active: row.active,
    } : null;
  }

  async getSenderById(senderId: string, userId: string) {
    const result = await this.pool.query(
      `SELECT id,from_name,from_email,smtp_host,smtp_port,smtp_username,smtp_password_encrypted,active
       FROM senders WHERE id=$1 AND user_id=$2`, [senderId, userId],
    );
    const row = result.rows[0];
    return row ? {
      id: row.id, fromName: row.from_name, fromEmail: row.from_email, smtpHost: row.smtp_host,
      smtpPort: row.smtp_port, smtpUsername: row.smtp_username,
      smtpPasswordEncrypted: row.smtp_password_encrypted, active: row.active,
    } : null;
  }

  async scheduleCampaign(userId: string, key: string, input: ScheduleInput, senderHourlyMax: number) {
    const client = await this.pool.connect();
    const requestHash = crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${userId}:${key}`]);
      const prior = await client.query(
        'SELECT request_hash,response_json FROM request_idempotency WHERE user_id=$1 AND idempotency_key=$2',
        [userId, key],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== requestHash) {
          const error = new Error('This Idempotency-Key was already used for a different request.') as Error & { statusCode?: number; code?: string };
          error.statusCode = 409; error.code = 'IDEMPOTENCY_KEY_REUSED'; throw error;
        }
        await client.query('COMMIT');
        return prior.rows[0].response_json;
      }

      const senderResult = await client.query(
        'SELECT id,from_email FROM senders WHERE id=$1 AND user_id=$2 AND active=true FOR SHARE',
        [input.senderId, userId],
      );
      if (!senderResult.rows[0]) {
        const error = new Error('Active sender not found.') as Error & { statusCode?: number; code?: string };
        error.statusCode = 404; error.code = 'SENDER_NOT_FOUND'; throw error;
      }

      const campaignId = crypto.randomUUID();
      const requestedAt = new Date(Math.max(Date.now(), new Date(input.startAt).getTime()));
      const effectiveHourlyLimit = Math.min(input.hourlyLimit, senderHourlyMax);
      const estimatedLast = estimateLastSlot(
        requestedAt.getTime(), input.recipients.length, effectiveHourlyLimit,
        Math.max(input.delayBetweenEmailsMs, Number(process.env.MIN_SENDER_SPACING_MS || 2000)),
      );
      await client.query(
        `INSERT INTO campaigns(id,user_id,sender_id,subject,body,requested_start_at,delay_between_emails_ms,hourly_limit)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [campaignId, userId, input.senderId, input.subject, input.body, requestedAt, input.delayBetweenEmailsMs, effectiveHourlyLimit],
      );

      const emailIds: string[] = [];
      for (let index = 0; index < input.recipients.length; index += 1) {
        const emailId = crypto.randomUUID();
        emailIds.push(emailId);
        const message: SendEmailJobData = {
          emailId, campaignId, userId, senderId: input.senderId,
          recipient: input.recipients[index], subject: input.subject, body: input.body,
          requestedAt: requestedAt.getTime(), scheduledAt: requestedAt.getTime(),
          campaignHourlyLimit: effectiveHourlyLimit, senderHourlyLimit: senderHourlyMax,
          delayBetweenEmailsMs: input.delayBetweenEmailsMs,
          messageId: `<${emailId}@${senderResult.rows[0].from_email.split('@').pop() || 'ethereal.email'}>`,
        };
        await client.query(
          `INSERT INTO email_messages(id,campaign_id,user_id,sender_id,recipient,subject,body,requested_at,scheduled_at,idempotency_key)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9)`,
          [emailId, campaignId, userId, input.senderId, input.recipients[index], input.subject, input.body, requestedAt, `${userId}:${key}:${input.recipients[index]}`],
        );
        await client.query(
          `INSERT INTO outbox_events(event_key,event_type,aggregate_id,payload) VALUES($1,'email.schedule.requested',$2,$3::jsonb)`,
          [`email.schedule:${emailId}`, emailId, JSON.stringify(message)],
        );
      }

      const response = {
        campaignId, status: 'scheduled' as const, recipientCount: emailIds.length,
        requestedStartAt: requestedAt.toISOString(), estimatedLastScheduledAt: new Date(estimatedLast).toISOString(), emailIds,
      };
      await client.query(
        `INSERT INTO request_idempotency(user_id,idempotency_key,request_hash,campaign_id,response_json)
         VALUES($1,$2,$3,$4,$5::jsonb)`,
        [userId, key, requestHash, campaignId, JSON.stringify(response)],
      );
      await client.query('COMMIT');
      return response;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listEmails(filters: EmailListFilters) {
    const where = ['e.user_id=$1'];
    const params: unknown[] = [filters.userId];
    if (filters.status) { params.push(filters.status); where.push(`e.status=$${params.length}`); }
    if (filters.senderId) { params.push(filters.senderId); where.push(`e.sender_id=$${params.length}`); }
    if (filters.campaignId) { params.push(filters.campaignId); where.push(`e.campaign_id=$${params.length}`); }
    const condition = where.join(' AND ');
    const count = await this.pool.query(`SELECT count(*)::int AS total FROM email_messages e WHERE ${condition}`, params);
    params.push(filters.pageSize, (filters.page - 1) * filters.pageSize);
    const result = await this.pool.query<EmailRow>(
      `${EMAIL_SELECT} WHERE ${condition} ORDER BY e.scheduled_at DESC,e.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { items: result.rows.map(publicEmail), page: filters.page, pageSize: filters.pageSize, total: count.rows[0].total as number };
  }

  async listEmailsByIds(userId: string, ids: string[]) {
    if (!ids.length) return [];
    const result = await this.pool.query<EmailRow>(`${EMAIL_SELECT} WHERE e.user_id=$1 AND e.id=ANY($2::uuid[])`, [userId, ids]);
    const byId = new Map(result.rows.map((row) => [row.id, publicEmail(row)]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }

  async getEmail(userId: string, emailId: string) {
    const result = await this.pool.query<EmailRow>(`${EMAIL_SELECT} WHERE e.user_id=$1 AND e.id=$2`, [userId, emailId]);
    return result.rows[0] ? publicEmail(result.rows[0]) : null;
  }

  async indexDocument(emailId: string): Promise<EmailIndexDocument | null> {
    const result = await this.pool.query(
      `SELECT e.id,e.user_id,e.campaign_id,e.sender_id,s.from_email AS sender_email,e.recipient,e.subject,e.body,
        e.status,e.requested_at,e.scheduled_at,e.sent_at,e.attempt_count,e.last_error,e.updated_at
       FROM email_messages e JOIN senders s ON s.id=e.sender_id WHERE e.id=$1`, [emailId],
    );
    const row = result.rows[0];
    return row ? {
      id: row.id, userId: row.user_id, campaignId: row.campaign_id, senderId: row.sender_id,
      senderEmail: row.sender_email, recipient: row.recipient, subject: row.subject, body: row.body,
      status: row.status as EmailSearchStatus, requestedAt: toIso(row.requested_at)!,
      scheduledAt: toIso(row.scheduled_at)!, sentAt: toIso(row.sent_at), attemptCount: row.attempt_count,
      lastError: row.last_error, updatedAt: toIso(row.updated_at)!,
    } : null;
  }

  async claimPendingScheduleEvents(limit: number, leaseMs: number): Promise<ScheduleOutboxEvent[]> {
    const result = await this.pool.query(
      `WITH picked AS (
         SELECT id FROM outbox_events WHERE event_type='email.schedule.requested' AND processed_at IS NULL
           AND (locked_until IS NULL OR locked_until < now()) ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED
       ) UPDATE outbox_events o SET locked_until=now()+($2::text||' milliseconds')::interval, attempts=attempts+1
         FROM picked WHERE o.id=picked.id RETURNING o.id,o.event_key,o.payload`, [limit, leaseMs],
    );
    return result.rows.map((row) => ({ id: row.id, eventKey: row.event_key, email: row.payload as SendEmailJobData }));
  }

  async setReservedSchedule(emailId: string, scheduledAt: number) {
    await this.pool.query(
      `UPDATE email_messages SET scheduled_at=to_timestamp($2/1000.0),updated_at=now() WHERE id=$1 AND status='scheduled'`,
      [emailId, scheduledAt],
    );
  }

  async markScheduleEventPublished(eventId: string, _bullJobId: string, _publishedAt: number) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const event = await client.query('UPDATE outbox_events SET processed_at=now(),locked_until=NULL,last_error=NULL WHERE id=$1 RETURNING aggregate_id', [eventId]);
      const emailId = event.rows[0]?.aggregate_id;
      if (emailId) {
        await client.query(
          `INSERT INTO outbox_events(event_key,event_type,aggregate_id,payload)
           VALUES('email.index:'||$1::text||':'||to_char(clock_timestamp(),'YYYYMMDDHH24MISSUS'),'email.index',$1,$2::jsonb)`,
          [emailId, JSON.stringify({ emailId })],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK'); throw error;
    } finally { client.release(); }
  }

  async releaseScheduleEvent(eventId: string, error: string) {
    await this.pool.query('UPDATE outbox_events SET locked_until=NULL,last_error=$2 WHERE id=$1', [eventId, error.slice(0, 500)]);
  }

  async enqueueSenderLimitNotificationOnce(input: { senderId: string; campaignId: string; limitingHourStart: number }) {
    const result = await this.pool.query(
      `SELECT s.user_id,s.from_email,c.hourly_limit FROM senders s JOIN campaigns c ON c.id=$2 WHERE s.id=$1`,
      [input.senderId, input.campaignId],
    );
    const info = result.rows[0];
    if (!info) return;
    const hour = new Date(input.limitingHourStart).toISOString();
    const payload = {
      userId: info.user_id, senderId: input.senderId, senderEmail: info.from_email,
      utcHourWindow: input.limitingHourStart, effectiveHourlyLimit: info.hourly_limit,
      currentCount: info.hourly_limit, campaignId: input.campaignId,
    };
    await this.pool.query(
      `INSERT INTO outbox_events(event_key,event_type,aggregate_id,payload)
       VALUES($1,'sender.rate_limit_hit',$2,$3::jsonb) ON CONFLICT(event_key) DO NOTHING`,
      [`slack.rate-limit:${input.senderId}:${hour.slice(0,13)}`, input.senderId, JSON.stringify(payload)],
    );
  }

  async claimSideEffects(limit = 50) {
    const result = await this.pool.query(
      `WITH picked AS (
         SELECT id FROM outbox_events WHERE event_type IN ('email.index','sender.rate_limit_hit') AND processed_at IS NULL
           AND (locked_until IS NULL OR locked_until < now()) ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED
       ) UPDATE outbox_events o SET locked_until=now()+interval '30 seconds',attempts=attempts+1
         FROM picked WHERE o.id=picked.id RETURNING o.id,o.event_type,o.payload`, [limit],
    );
    return result.rows as Array<{id:string;event_type:string;payload:Record<string, unknown>}>;
  }

  async finishSideEffect(id: string) {
    await this.pool.query('UPDATE outbox_events SET processed_at=now(),locked_until=NULL,last_error=NULL WHERE id=$1', [id]);
  }

  async retrySideEffect(id: string, error: string) {
    const delaySeconds = 2;
    await this.pool.query(
      `UPDATE outbox_events SET locked_until=now()+($3::text||' seconds')::interval,last_error=$2 WHERE id=$1`,
      [id, error.slice(0, 500), delaySeconds],
    );
  }

  async claimForSend(emailId: string, jobId: string, now: number, leaseMs: number): Promise<SendClaimResult> {
    const result = await this.pool.query(
      `UPDATE email_messages SET status='sending',sending_job_id=$2,sending_lease_until=to_timestamp(($3+$4)/1000.0),updated_at=now()
       WHERE id=$1 AND (status='scheduled' OR (status='sending' AND sending_lease_until < to_timestamp($3/1000.0)))
       RETURNING id`, [emailId, jobId, now, leaseMs],
    );
    if (result.rowCount) return 'claimed';
    const existing = await this.pool.query('SELECT status FROM email_messages WHERE id=$1', [emailId]);
    if (!existing.rows[0]) return 'terminal';
    if (existing.rows[0].status === 'sent' || existing.rows[0].status === 'failed' || existing.rows[0].status === 'cancelled') return 'terminal';
    if (existing.rows[0].status === 'sending') return 'busy';
    return 'already-sent';
  }

  async markSent(input: { emailId: string; providerMessageId: string | null; sentAt: number }) {
    const result = await this.pool.query(
      `UPDATE email_messages SET status='sent',sent_at=to_timestamp($3/1000.0),provider_message_id=$2,
         last_error=NULL,sending_lease_until=NULL,updated_at=now() WHERE id=$1 AND status='sending'`,
      [input.emailId, input.providerMessageId, input.sentAt],
    );
    if (!result.rowCount) throw new Error('Could not persist sent email state.');
    await this.enqueueIndexEvent(input.emailId);
  }

  async recordSendFailure(input: { emailId: string; error: string; failedAt: number; willRetry: boolean }) {
    await this.pool.query(
      `UPDATE email_messages SET status=$2,attempt_count=attempt_count+1,last_error=$3,sending_lease_until=NULL,updated_at=now()
       WHERE id=$1 AND status='sending'`,
      [input.emailId, input.willRetry ? 'scheduled' : 'failed', input.error.slice(0, 500)],
    );
    await this.enqueueIndexEvent(input.emailId);
  }

  async markDeliveryUnknown(input: { emailId: string; error: string; occurredAt: number }) {
    await this.pool.query(
      `UPDATE email_messages SET status='failed',attempt_count=attempt_count+1,last_error=$2,sending_lease_until=NULL,updated_at=now()
       WHERE id=$1 AND status='sending'`, [input.emailId, input.error.slice(0, 500)],
    );
    await this.enqueueIndexEvent(input.emailId);
  }

  async markFinalFailure(input: { emailId: string; error: string; failedAt: number }) {
    await this.pool.query(
      `UPDATE email_messages SET status='failed',last_error=$2,sending_lease_until=NULL,updated_at=now()
       WHERE id=$1 AND status IN ('sending','scheduled')`, [input.emailId, input.error.slice(0, 500)],
    );
    await this.enqueueIndexEvent(input.emailId);
  }

  private async enqueueIndexEvent(emailId: string) {
    await this.pool.query(
      `INSERT INTO outbox_events(event_key,event_type,aggregate_id,payload)
       VALUES('email.index:'||$1::text||':'||to_char(clock_timestamp(),'YYYYMMDDHH24MISSUS'),'email.index',$1,$2::jsonb)
       ON CONFLICT(event_key) DO NOTHING`, [emailId, JSON.stringify({ emailId })],
    );
  }

  async findActiveByUserId(userId: string): Promise<SlackIntegrationRecord | null> {
    const result = await this.pool.query(
      `SELECT id,user_id,team_id,workspace_name,encrypted_bot_token,encrypted_webhook_url,channel_id,channel_name,connected_at,revoked_at
       FROM slack_integrations WHERE user_id=$1`, [userId],
    );
    const row = result.rows[0];
    return row ? {
      id: row.id, userId: row.user_id, teamId: row.team_id, workspaceName: row.workspace_name,
      encryptedBotToken: row.encrypted_bot_token, encryptedWebhookUrl: row.encrypted_webhook_url,
      channelId: row.channel_id, channelName: row.channel_name,
      connectedAt: row.connected_at, revokedAt: row.revoked_at,
    } : null;
  }

  async upsertConnection(input: UpsertSlackConnectionInput): Promise<SlackIntegrationRecord> {
    await this.pool.query(
      `INSERT INTO slack_integrations(user_id,team_id,workspace_name,encrypted_bot_token,encrypted_webhook_url,channel_id,channel_name,connected_at,revoked_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,now(),NULL) ON CONFLICT(user_id) DO UPDATE SET team_id=EXCLUDED.team_id,
       workspace_name=EXCLUDED.workspace_name,encrypted_bot_token=EXCLUDED.encrypted_bot_token,
       encrypted_webhook_url=EXCLUDED.encrypted_webhook_url,channel_id=EXCLUDED.channel_id,
       channel_name=EXCLUDED.channel_name,connected_at=now(),revoked_at=NULL`,
      [input.userId,input.teamId,input.workspaceName,input.encryptedBotToken,input.encryptedWebhookUrl ?? null,input.channelId ?? null,input.channelName ?? null],
    );
    return (await this.findActiveByUserId(input.userId))!;
  }

  async disconnectByUserId(userId: string) {
    await this.pool.query('UPDATE slack_integrations SET revoked_at=now() WHERE user_id=$1', [userId]);
  }

  private publicSender(row: Record<string, any>) {
    return {
      id: row.id, fromName: row.from_name, fromEmail: row.from_email, smtpHost: row.smtp_host,
      smtpPort: row.smtp_port, smtpUsername: row.smtp_username, active: row.active,
      createdAt: toIso(row.created_at),
    };
  }
}

function estimateLastSlot(startAt: number, count: number, hourlyLimit: number, spacingMs: number): number {
  let candidate = startAt;
  let currentHour = Math.floor(candidate / 3_600_000) * 3_600_000;
  let usedThisHour = 0;
  let last = startAt;
  for (let index = 0; index < count; index += 1) {
    let hour = Math.floor(candidate / 3_600_000) * 3_600_000;
    if (hour !== currentHour) { currentHour = hour; usedThisHour = 0; }
    if (usedThisHour >= hourlyLimit) {
      candidate = currentHour + 3_600_000;
      currentHour = candidate;
      usedThisHour = 0;
    }
    last = candidate;
    usedThisHour += 1;
    candidate += spacingMs;
  }
  return last;
}
