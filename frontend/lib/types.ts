export type EmailStatus = "scheduled" | "sending" | "sent" | "failed" | "cancelled";

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
}

export interface Sender {
  id: string;
  fromName: string;
  fromEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  active: boolean;
  createdAt: string;
}

export interface CreateSenderRequest {
  fromName: string;
  fromEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  smtpPassword: string;
}

export interface SenderTestResponse {
  ok: boolean;
  previewUrl?: string;
  error?: string;
}

export interface ScheduleCampaignRequest {
  senderId: string;
  subject: string;
  body: string;
  recipients: string[];
  startAt: string;
  delayBetweenEmailsMs: number;
  hourlyLimit: number;
}

export interface ScheduleCampaignResponse {
  campaignId: string;
  status: "scheduled";
  recipientCount: number;
  requestedStartAt: string;
  estimatedLastScheduledAt: string;
  emailIds: string[];
}

export interface EmailMessage {
  id: string;
  campaignId: string;
  recipient: string;
  subject: string;
  senderId: string;
  senderEmail: string;
  status: EmailStatus;
  requestedAt: string;
  scheduledAt: string;
  sentAt: string | null;
  attemptCount: number;
  lastError: string | null;
}

export interface PageResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface EmailListQuery {
  status?: EmailStatus;
  query?: string;
  senderId?: string;
  campaignId?: string;
  page?: number;
  pageSize?: number;
  signal?: AbortSignal;
}

export interface SlackStatus {
  connected: boolean;
  workspaceName?: string;
}

export interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: unknown;
  };
}
