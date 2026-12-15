/**
 * Email status values shared across PostgreSQL and Elasticsearch.
 */
export type EmailSearchStatus = 'scheduled' | 'sending' | 'sent' | 'failed' | 'cancelled';

/**
 * Document indexed in Elasticsearch using PostgreSQL EmailMessage.id as _id.
 */
export interface EmailIndexDocument {
  id: string;
  userId: string;
  campaignId: string;
  senderId: string;
  senderEmail: string;
  recipient: string;
  subject: string;
  body: string;
  status: EmailSearchStatus;
  requestedAt: string;
  scheduledAt: string;
  sentAt: string | null;
  attemptCount: number;
  lastError: string | null;
  updatedAt: string;
}

/**
 * Query parameters for user-scoped email search in Elasticsearch.
 */
export interface SearchEmailsQuery {
  userId: string;
  query?: string;
  status?: EmailSearchStatus;
  senderId?: string;
  campaignId?: string;
  page?: number;
  pageSize?: number;
}

/**
 * Individual search hit returned to the API layer for PostgreSQL hydration.
 */
export interface EmailSearchHit {
  id: string;
  score: number | null;
  status: EmailSearchStatus;
  scheduledAt: string;
  sentAt: string | null;
}

/**
 * Paginated search response returned by ElasticsearchService.searchEmails.
 */
export interface SearchEmailsResult {
  emailIds: string[];
  total: number;
  page: number;
  pageSize: number;
  hits: EmailSearchHit[];
}

/**
 * Configuration for the Elasticsearch client and emails index.
 */
export interface ElasticsearchConfig {
  node: string;
  indexName?: string;
  username?: string;
  password?: string;
  apiKey?: string;
  requestTimeoutMs?: number;
}

/**
 * Dependency health check result for GET /api/v1/health.
 */
export interface ElasticsearchHealthResult {
  ok: boolean;
  clusterStatus?: string;
  latencyMs: number;
  error?: string;
}
