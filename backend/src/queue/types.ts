export const EMAIL_QUEUE_NAME = "reachinbox-email";
export const SEND_EMAIL_JOB_NAME = "send-email";

export type EmailMessageStatus =
  | "scheduled"
  | "sending"
  | "sent"
  | "failed"
  | "cancelled";

export interface SendEmailJobData {
  emailId: string;
  campaignId: string;
  userId: string;
  senderId: string;
  recipient: string;
  subject: string;
  body: string;
  requestedAt: number;
  scheduledAt: number;
  campaignHourlyLimit: number;
  senderHourlyLimit: number;
  delayBetweenEmailsMs: number;
  /** Stable RFC Message-ID for provider-side correlation and support. */
  messageId: string;
}

export interface ScheduleOutboxEvent {
  id: string;
  eventKey: string;
  email: SendEmailJobData;
}

export interface SlotReservation {
  scheduledAt: number;
  deferred: boolean;
  reason?: "sender-hourly-limit" | "campaign-hourly-limit" | "sender-spacing";
  limitingHourStart?: number;
}

export interface EtherealSendResult {
  providerMessageId?: string;
}

export interface EmailTransport {
  send(message: SendEmailJobData): Promise<EtherealSendResult>;
}

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export const consoleLogger: Logger = {
  info: (message, fields) => console.info(message, fields ?? ""),
  warn: (message, fields) => console.warn(message, fields ?? ""),
  error: (message, fields) => console.error(message, fields ?? ""),
};
