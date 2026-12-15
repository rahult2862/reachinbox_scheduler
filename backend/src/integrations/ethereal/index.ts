import type { EtherealConfig } from './types';

export { classifySmtpError, EtherealTransportError } from './errors';
export { buildStableMessageId, createEtherealService } from './transport';
export type {
  EtherealConfig,
  EtherealSenderConfig,
  EtherealTestAccount,
  SecretCipher,
  SendEtherealEmailInput,
  SendEtherealEmailResult,
  VerifySenderResult,
} from './types';

/**
 * Loads Ethereal SMTP transport settings from environment variables.
 */
export function loadEtherealConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): EtherealConfig {
  const allowedHosts = (env.ETHEREAL_ALLOWED_HOSTS || 'smtp.ethereal.email')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);

  return {
    allowedHosts,
    connectionTimeoutMs: Number(env.ETHEREAL_CONNECTION_TIMEOUT_MS || '10000'),
    greetingTimeoutMs: Number(env.ETHEREAL_GREETING_TIMEOUT_MS || '10000'),
    socketTimeoutMs: Number(env.ETHEREAL_SOCKET_TIMEOUT_MS || '20000'),
    pool: env.ETHEREAL_SMTP_POOL ? env.ETHEREAL_SMTP_POOL !== 'false' : true,
    maxConnections: Number(env.ETHEREAL_MAX_CONNECTIONS || '3'),
    maxMessages: Number(env.ETHEREAL_MAX_MESSAGES || '100'),
    sendTestProbeOnVerify: env.ETHEREAL_SEND_PROBE_ON_VERIFY === 'true',
  };
}
