/**
 * Raised when Elasticsearch is unreachable or unhealthy so GET /api/v1/emails
 * search requests can return HTTP 503 with code SEARCH_UNAVAILABLE.
 */
export class ElasticsearchUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = 'SEARCH_UNAVAILABLE';

  constructor(message: string = 'Email search service is temporarily unavailable.', cause?: unknown) {
    super(message);
    this.name = 'ElasticsearchUnavailableError';
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

/**
 * Extracts Elasticsearch error type if present on a ResponseError payload.
 */
export function getElasticErrorType(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') {
    return undefined;
  }
  const meta = (err as { meta?: { body?: { error?: { type?: unknown } } } }).meta;
  const type = meta?.body?.error?.type;
  return typeof type === 'string' ? type : undefined;
}

/**
 * Extracts HTTP status code from an Elasticsearch client error if available.
 */
export function getElasticStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') {
    return undefined;
  }
  const statusCode = (err as { statusCode?: unknown; meta?: { statusCode?: unknown } }).statusCode
    ?? (err as { meta?: { statusCode?: unknown } }).meta?.statusCode;
  return typeof statusCode === 'number' ? statusCode : undefined;
}

/**
 * Determines whether an Elasticsearch failure represents cluster/transport unavailability.
 */
export function isElasticsearchUnavailable(err: unknown): boolean {
  if (err instanceof ElasticsearchUnavailableError) {
    return true;
  }
  const statusCode = getElasticStatusCode(err);
  if (statusCode !== undefined && statusCode >= 500) {
    return true;
  }
  const name = err instanceof Error ? err.name : '';
  return (
    name === 'ConnectionError' ||
    name === 'TimeoutError' ||
    name === 'NoLivingConnectionsError'
  );
}
