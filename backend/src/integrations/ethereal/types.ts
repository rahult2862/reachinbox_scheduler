/**
 * Adapter interface for encrypting/decrypting stored integration secrets at rest.
 */
export interface SecretCipher {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

/**
 * Stored Ethereal sender account passed into the transport layer.
 */
export interface EtherealSenderConfig {
  id: string;
  fromName: string;
  fromEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  smtpPasswordEncrypted: string;
  secure?: boolean;
  active?: boolean;
}

/**
 * Payload required to send one scheduled email via Ethereal SMTP.
 */
export interface SendEtherealEmailInput {
  emailId: string;
  campaignId?: string;
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  replyTo?: string;
  messageId?: string;
}

/**
 * Result returned after Ethereal SMTP accepts a message.
 */
export interface SendEtherealEmailResult {
  providerMessageId: string;
  previewUrl?: string;
  accepted: string[];
  rejected: string[];
  response: string;
}

/**
 * Result returned by POST /api/v1/senders/:senderId/test.
 */
export interface VerifySenderResult {
  ok: boolean;
  previewUrl?: string;
  error?: string;
}

/**
 * Provisioned Ethereal test credentials for local development/testing.
 */
export interface EtherealTestAccount {
  user: string;
  pass: string;
  smtpHost: string;
  smtpPort: number;
  secure: boolean;
  webUrl: string;
}

/**
 * Configuration options for the Ethereal SMTP service.
 */
export interface EtherealConfig {
  allowedHosts?: string[];
  connectionTimeoutMs?: number;
  greetingTimeoutMs?: number;
  socketTimeoutMs?: number;
  pool?: boolean;
  maxConnections?: number;
  maxMessages?: number;
  sendTestProbeOnVerify?: boolean;
}
