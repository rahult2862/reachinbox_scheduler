import crypto from 'node:crypto';
import nodemailer, { type SentMessageInfo, type Transporter } from 'nodemailer';
import SMTPTransport = require('nodemailer/lib/smtp-transport');
import SMTPPool = require('nodemailer/lib/smtp-pool');
import { classifySmtpError, EtherealTransportError } from './errors';
import type {
  EtherealConfig,
  EtherealSenderConfig,
  EtherealTestAccount,
  SecretCipher,
  SendEtherealEmailInput,
  SendEtherealEmailResult,
  VerifySenderResult,
} from './types';

const DEFAULT_ALLOWED_HOSTS = ['smtp.ethereal.email'];
const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;
const DEFAULT_GREETING_TIMEOUT_MS = 10_000;
const DEFAULT_SOCKET_TIMEOUT_MS = 20_000;

interface CachedTransport {
  fingerprint: string;
  transporter: Transporter<SentMessageInfo>;
}

/**
 * Formats an RFC-5322 sender header value safely.
 */
function formatSenderAddress(fromName: string, fromEmail: string): string {
  const cleanName = fromName.replace(/[\r\n"]/g, '').trim();
  const cleanEmail = fromEmail.replace(/[\r\n<>]/g, '').trim();
  return cleanName ? `"${cleanName}" <${cleanEmail}>` : cleanEmail;
}

/**
 * Produces a deterministic Message-ID header anchored to the PostgreSQL email ID.
 */
export function buildStableMessageId(emailId: string, fromEmail: string): string {
  const atIndex = fromEmail.lastIndexOf('@');
  const rawDomain = atIndex > -1 ? fromEmail.slice(atIndex + 1) : 'ethereal.email';
  const domain = rawDomain.replace(/[^a-zA-Z0-9.-]/g, '') || 'ethereal.email';
  const cleanId = emailId.replace(/[^a-zA-Z0-9._-]/g, '');
  return `<${cleanId}@${domain}>`;
}

/**
 * Escapes plain text body into minimal safe HTML when no htmlBody is supplied.
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Creates a multi-sender Ethereal SMTP transport manager with pooled connections.
 */
export function createEtherealService(deps: {
  cipher: SecretCipher;
  config?: EtherealConfig;
  nodemailerModule?: typeof nodemailer;
}) {
  const mailer = deps.nodemailerModule ?? nodemailer;
  const cfg = deps.config ?? {};
  const allowedHosts = new Set(
    (cfg.allowedHosts && cfg.allowedHosts.length > 0 ? cfg.allowedHosts : DEFAULT_ALLOWED_HOSTS)
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean),
  );
  const transportPool = new Map<string, CachedTransport>();

  const assertValidSender = (sender: EtherealSenderConfig): string => {
    if (sender.active === false) {
      throw new EtherealTransportError('Sender account is inactive.', {
        code: 'SENDER_INACTIVE',
        permanent: true,
      });
    }
    const normalizedHost = sender.smtpHost.trim().toLowerCase();
    if (!allowedHosts.has(normalizedHost)) {
      throw new EtherealTransportError(
        `SMTP host "${sender.smtpHost}" is not in allowed Ethereal hosts.`,
        { code: 'DISALLOWED_SMTP_HOST', permanent: true },
      );
    }
    if (!Number.isInteger(sender.smtpPort) || sender.smtpPort < 1 || sender.smtpPort > 65535) {
      throw new EtherealTransportError('Invalid SMTP port configured for sender.', {
        code: 'INVALID_SMTP_PORT',
        permanent: true,
      });
    }
    return deps.cipher.decrypt(sender.smtpPasswordEncrypted);
  };

  const getOrCreateTransporter = (
    sender: EtherealSenderConfig,
    plaintextPassword: string,
  ): Transporter<SentMessageInfo> => {
    const passwordDigest = crypto.createHash('sha256').update(plaintextPassword).digest('hex');
    const secure = sender.secure ?? sender.smtpPort === 465;
    const fingerprint = [
      sender.smtpHost.trim().toLowerCase(),
      sender.smtpPort,
      secure ? '1' : '0',
      sender.smtpUsername,
      passwordDigest,
    ].join(':');

    const existing = transportPool.get(sender.id);
    if (existing && existing.fingerprint === fingerprint) {
      return existing.transporter;
    }

    if (existing) {
      existing.transporter.close();
      transportPool.delete(sender.id);
    }

    const smtpOptions: SMTPTransport.Options = {
      host: sender.smtpHost.trim(),
      port: sender.smtpPort,
      secure,
      auth: {
        user: sender.smtpUsername,
        pass: plaintextPassword,
      },
      connectionTimeout: cfg.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS,
      greetingTimeout: cfg.greetingTimeoutMs ?? DEFAULT_GREETING_TIMEOUT_MS,
      socketTimeout: cfg.socketTimeoutMs ?? DEFAULT_SOCKET_TIMEOUT_MS,
    };
    const transporter = cfg.pool === false
      ? mailer.createTransport(smtpOptions)
      : mailer.createTransport({
          ...smtpOptions,
          pool: true,
          maxConnections: cfg.maxConnections ?? 3,
          maxMessages: cfg.maxMessages ?? 100,
        } satisfies SMTPPool.Options);

    transportPool.set(sender.id, { fingerprint, transporter });
    return transporter;
  };

  return {
    /**
     * Encrypts a raw SMTP password via the configured SecretCipher adapter before persistence.
     */
    encryptSmtpPassword(plaintextPassword: string): string {
      return deps.cipher.encrypt(plaintextPassword);
    },

    /**
     * Verifies SMTP connectivity for a sender and optionally sends a probe message for a preview URL.
     */
    async verifySender(
      sender: EtherealSenderConfig,
      options?: { sendProbe?: boolean; probeRecipient?: string },
    ): Promise<VerifySenderResult> {
      try {
        const password = assertValidSender(sender);
        const transporter = getOrCreateTransporter(sender, password);
        await transporter.verify();

        const shouldSendProbe = options?.sendProbe ?? cfg.sendTestProbeOnVerify ?? false;
        if (!shouldSendProbe) {
          return { ok: true };
        }

        const info = await transporter.sendMail({
          from: formatSenderAddress(sender.fromName, sender.fromEmail),
          to: options?.probeRecipient ?? sender.fromEmail,
          subject: 'ReachInbox Ethereal Sender Verification',
          text: 'Your Ethereal SMTP sender configuration was verified successfully.',
        });

        const preview = mailer.getTestMessageUrl(info);
        return {
          ok: true,
          previewUrl: typeof preview === 'string' ? preview : undefined,
        };
      } catch (err) {
        const classified = classifySmtpError(err);
        return {
          ok: false,
          error: classified.safeMessage,
        };
      }
    },

    /**
     * Sends a single email through the sender's pooled Ethereal SMTP transport.
     */
    async sendEmail(
      sender: EtherealSenderConfig,
      input: SendEtherealEmailInput,
    ): Promise<SendEtherealEmailResult> {
      let password: string;
      try {
        password = assertValidSender(sender);
      } catch (err) {
        if (err instanceof EtherealTransportError) {
          throw err;
        }
        throw new EtherealTransportError('Failed to decrypt sender SMTP credentials.', {
          code: 'DECRYPT_FAILED',
          permanent: true,
          cause: err,
        });
      }

      const transporter = getOrCreateTransporter(sender, password);
      const messageId = input.messageId || buildStableMessageId(input.emailId, sender.fromEmail);

      try {
        const info = await transporter.sendMail({
          from: formatSenderAddress(sender.fromName, sender.fromEmail),
          to: input.to,
          replyTo: input.replyTo,
          subject: input.subject,
          text: input.body,
          html: input.htmlBody ?? `<pre style="font-family:inherit;white-space:pre-wrap">${escapeHtml(input.body)}</pre>`,
          messageId,
          headers: {
            'X-ReachInbox-Email-Id': input.emailId,
            ...(input.campaignId ? { 'X-ReachInbox-Campaign-Id': input.campaignId } : {}),
          },
        });

        const accepted = (info.accepted ?? []).map(String);
        const rejected = (info.rejected ?? []).map(String);
        if (rejected.length > 0 && accepted.length === 0) {
          throw new EtherealTransportError(
            `Ethereal SMTP rejected recipient(s): ${rejected.join(', ')}`,
            { code: 'RECIPIENT_REJECTED', permanent: true },
          );
        }

        const preview = mailer.getTestMessageUrl(info);
        return {
          providerMessageId: info.messageId || messageId,
          previewUrl: typeof preview === 'string' ? preview : undefined,
          accepted,
          rejected,
          response: info.response || '',
        };
      } catch (err) {
        if (err instanceof EtherealTransportError) {
          throw err;
        }
        const classified = classifySmtpError(err);
        throw new EtherealTransportError(classified.safeMessage, {
          code: classified.code,
          permanent: classified.permanent,
          smtpCode: classified.smtpCode,
          cause: err,
        });
      }
    },

    /**
     * Generates a fresh Ethereal Email test account via Nodemailer.
     */
    async createTestAccount(): Promise<EtherealTestAccount> {
      const account = await mailer.createTestAccount();
      return {
        user: account.user,
        pass: account.pass,
        smtpHost: account.smtp.host,
        smtpPort: account.smtp.port,
        secure: account.smtp.secure,
        webUrl: account.web,
      };
    },

    /**
     * Evicts and closes a single sender's cached transporter (e.g. after deactivation).
     */
    evictSender(senderId: string): void {
      const cached = transportPool.get(senderId);
      if (cached) {
        cached.transporter.close();
        transportPool.delete(senderId);
      }
    },

    /**
     * Closes all pooled Nodemailer transporters for graceful worker/server shutdown.
     */
    async closeAll(): Promise<void> {
      for (const cached of transportPool.values()) {
        cached.transporter.close();
      }
      transportPool.clear();
    },
  };
}
