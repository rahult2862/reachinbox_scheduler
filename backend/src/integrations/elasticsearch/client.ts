import { Client } from '@elastic/elasticsearch';
import {
  ElasticsearchUnavailableError,
  getElasticErrorType,
  isElasticsearchUnavailable,
} from './errors';
import type {
  ElasticsearchConfig,
  ElasticsearchHealthResult,
  EmailIndexDocument,
  SearchEmailsQuery,
  SearchEmailsResult,
} from './types';

const DEFAULT_INDEX_NAME = 'reachinbox_emails';
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 25;

function escapeWildcardValue(input: string): string {
  return input.replace(/([*?\\])/g, '\\$1');
}

function buildClient(config: ElasticsearchConfig): Client {
  if (!config.node) {
    throw new Error('ElasticsearchConfig.node is required.');
  }
  const auth = config.apiKey
    ? { apiKey: config.apiKey }
    : config.username && config.password
      ? { username: config.username, password: config.password }
      : undefined;

  return new Client({
    node: config.node,
    ...(auth ? { auth } : {}),
    requestTimeout: config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
  });
}

/**
 * Creates the Elasticsearch service for idempotent email indexing, user-scoped search,
 * and dependency health checks.
 */
export function createElasticsearchService(deps: {
  config: ElasticsearchConfig;
  client?: Client;
}) {
  const client = deps.client ?? buildClient(deps.config);
  const indexName = deps.config.indexName || DEFAULT_INDEX_NAME;

  const ensureIndex = async (): Promise<void> => {
    const exists = await client.indices.exists({ index: indexName });
    if (exists) {
      return;
    }

    try {
      await client.indices.create({
        index: indexName,
        mappings: {
          properties: {
            id: { type: 'keyword' },
            userId: { type: 'keyword' },
            campaignId: { type: 'keyword' },
            senderId: { type: 'keyword' },
            senderEmail: { type: 'keyword' },
            recipient: {
              type: 'text',
              fields: {
                keyword: { type: 'keyword', ignore_above: 320 },
              },
            },
            subject: { type: 'text' },
            body: { type: 'text' },
            status: { type: 'keyword' },
            requestedAt: { type: 'date' },
            scheduledAt: { type: 'date' },
            sentAt: { type: 'date' },
            attemptCount: { type: 'integer' },
            lastError: { type: 'text' },
            updatedAt: { type: 'date' },
          },
        },
      });
    } catch (err) {
      if (getElasticErrorType(err) !== 'resource_already_exists_exception') {
        throw err;
      }
    }
  };

  return {
    indexName,

    /**
     * Ensures the emails index and field mappings exist idempotently.
     */
    ensureIndex,

    /**
     * Idempotently indexes or updates an email document keyed by PostgreSQL email ID.
     */
    async upsertEmail(
      doc: EmailIndexDocument,
      options?: { refresh?: boolean | 'wait_for' },
    ): Promise<void> {
      try {
        await client.index({
          index: indexName,
          id: doc.id,
          document: doc,
          refresh: options?.refresh ?? false,
        });
      } catch (err) {
        if (getElasticErrorType(err) === 'index_not_found_exception') {
          await ensureIndex();
          await client.index({
            index: indexName,
            id: doc.id,
            document: doc,
            refresh: options?.refresh ?? false,
          });
          return;
        }
        throw err;
      }
    },

    /**
     * Idempotently bulk-upserts multiple email documents for outbox catch-up or backfill.
     */
    async bulkUpsertEmails(
      docs: EmailIndexDocument[],
      options?: { refresh?: boolean | 'wait_for' },
    ): Promise<{ indexed: number; errors: number }> {
      if (docs.length === 0) {
        return { indexed: 0, errors: 0 };
      }

      await ensureIndex();
      const operations = docs.flatMap((doc) => [
        { index: { _index: indexName, _id: doc.id } },
        doc,
      ]);

      const response = await client.bulk({
        operations,
        refresh: options?.refresh ?? false,
      });

      const failedItems = response.items.filter((item) => Boolean(item.index?.error)).length;
      return {
        indexed: docs.length - failedItems,
        errors: failedItems,
      };
    },

    /**
     * Searches a user's emails by recipient, subject, and body with optional status/sender/campaign filters.
     * Throws ElasticsearchUnavailableError (503) if Elasticsearch cannot be reached.
     */
    async searchEmails(params: SearchEmailsQuery): Promise<SearchEmailsResult> {
      const page = Math.max(1, Math.floor(params.page ?? 1));
      const pageSize = Math.min(
        MAX_PAGE_SIZE,
        Math.max(1, Math.floor(params.pageSize ?? DEFAULT_PAGE_SIZE)),
      );
      const from = (page - 1) * pageSize;

      const filters: Array<Record<string, unknown>> = [{ term: { userId: params.userId } }];
      if (params.status) {
        filters.push({ term: { status: params.status } });
      }
      if (params.senderId) {
        filters.push({ term: { senderId: params.senderId } });
      }
      if (params.campaignId) {
        filters.push({ term: { campaignId: params.campaignId } });
      }

      const trimmedQuery = params.query?.trim();
      const shouldClauses = trimmedQuery
        ? [
            {
              multi_match: {
                query: trimmedQuery,
                fields: ['recipient^3', 'subject^2', 'body'],
                type: 'best_fields' as const,
                fuzziness: 'AUTO' as const,
                prefix_length: 1,
              },
            },
            {
              wildcard: {
                'recipient.keyword': {
                  value: `*${escapeWildcardValue(trimmedQuery)}*`,
                  case_insensitive: true,
                },
              },
            },
          ]
        : [];

      try {
        const result = await client.search<EmailIndexDocument>({
          index: indexName,
          from,
          size: pageSize,
          _source: ['id', 'status', 'scheduledAt', 'sentAt'],
          query: {
            bool: {
              filter: filters,
              ...(shouldClauses.length > 0
                ? { should: shouldClauses, minimum_should_match: 1 }
                : {}),
            },
          },
          sort: trimmedQuery
            ? ['_score', { scheduledAt: 'desc' }]
            : [{ scheduledAt: 'desc' }, { requestedAt: 'desc' }],
        });

        const rawTotal = result.hits.total;
        const total = typeof rawTotal === 'number' ? rawTotal : (rawTotal?.value ?? 0);
        const hits = result.hits.hits.map((hit) => {
          const src = hit._source;
          return {
            id: src?.id ?? hit._id ?? '',
            score: hit._score ?? null,
            status: src?.status ?? 'scheduled',
            scheduledAt: src?.scheduledAt ?? '',
            sentAt: src?.sentAt ?? null,
          };
        });

        return {
          emailIds: hits.map((hit) => hit.id).filter(Boolean),
          total,
          page,
          pageSize,
          hits,
        };
      } catch (err) {
        if (getElasticErrorType(err) === 'index_not_found_exception') {
          return { emailIds: [], total: 0, page, pageSize, hits: [] };
        }
        if (isElasticsearchUnavailable(err)) {
          throw new ElasticsearchUnavailableError(
            'Elasticsearch is currently unavailable for email search.',
            err,
          );
        }
        throw err;
      }
    },

    /**
     * Checks Elasticsearch availability for GET /api/v1/health without throwing.
     */
    async checkHealth(): Promise<ElasticsearchHealthResult> {
      const startedAt = Date.now();
      try {
        const health = await client.cluster.health({ timeout: '2s' });
        return {
          ok: health.status === 'green' || health.status === 'yellow',
          clusterStatus: health.status,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          error: err instanceof Error ? err.message : 'Elasticsearch health check failed',
        };
      }
    },

    /**
     * Closes the underlying Elasticsearch client connections.
     */
    async close(): Promise<void> {
      await client.close();
    },
  };
}
