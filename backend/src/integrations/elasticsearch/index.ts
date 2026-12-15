import type { ElasticsearchConfig } from './types';

export { createElasticsearchService } from './client';
export { ElasticsearchUnavailableError, isElasticsearchUnavailable } from './errors';
export type {
  ElasticsearchConfig,
  ElasticsearchHealthResult,
  EmailIndexDocument,
  EmailSearchHit,
  EmailSearchStatus,
  SearchEmailsQuery,
  SearchEmailsResult,
} from './types';

/**
 * Loads Elasticsearch configuration from environment variables.
 */
export function loadElasticsearchConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ElasticsearchConfig {
  return {
    node: env.ELASTICSEARCH_URL || 'http://localhost:9200',
    indexName: env.ELASTICSEARCH_EMAILS_INDEX || 'reachinbox_emails',
    username: env.ELASTICSEARCH_USERNAME || undefined,
    password: env.ELASTICSEARCH_PASSWORD || undefined,
    apiKey: env.ELASTICSEARCH_API_KEY || undefined,
    requestTimeoutMs: Number(env.ELASTICSEARCH_REQUEST_TIMEOUT_MS || '5000'),
  };
}
