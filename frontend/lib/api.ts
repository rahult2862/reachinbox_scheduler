import type {
  ApiErrorBody,
  CreateSenderRequest,
  EmailListQuery,
  EmailMessage,
  PageResult,
  ScheduleCampaignRequest,
  ScheduleCampaignResponse,
  Sender,
  SenderTestResponse,
  SessionUser,
  SlackStatus,
} from "./types";

const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(/\/$/, "");

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const unauthorizedListeners = new Set<() => void>();

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

function notifyUnauthorized(): void {
  unauthorizedListeners.forEach((listener) => listener());
}

export function apiUrl(path: string): string {
  return `${apiBase}${path}`;
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function errorFrom(status: number, body: unknown, fallback: string): ApiError {
  const record = body as ApiErrorBody | null;
  const code = record?.error?.code || "request_failed";
  const message = record?.error?.message || fallback;
  return new ApiError(status, code, message, record?.error?.details);
}

async function request<T>(path: string, init: RequestInit = {}, notifyOn401 = true): Promise<T> {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      ...init,
      credentials: "include",
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "network_error", "The API is unreachable. Start the backend and refresh.");
  }

  if (response.status === 204) return undefined as T;

  const body = await parseBody(response);
  if (!response.ok) {
    const apiError = errorFrom(response.status, body, response.statusText || "Request failed");
    if (response.status === 401 && notifyOn401) notifyUnauthorized();
    throw apiError;
  }
  return body as T;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function unwrapItems<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  const record = asRecord(body);
  if (record && Array.isArray(record.items)) return record.items as T[];
  return [];
}

function unwrapSender(body: unknown): Sender {
  const record = asRecord(body);
  if (record && record.sender && typeof record.sender === "object") return record.sender as Sender;
  return body as Sender;
}

export const api = {
  googleStartUrl: () => apiUrl("/api/v1/auth/google"),
  slackConnectUrl: () => apiUrl("/api/v1/integrations/slack/connect"),
  queueDashboardUrl: () => apiUrl("/admin/queues"),

  async me(): Promise<SessionUser | null> {
    try {
      const body = await request<{ user: SessionUser }>("/api/v1/auth/me", {}, false);
      return body.user;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
      throw error;
    }
  },

  logout(): Promise<void> {
    return request<void>("/api/v1/auth/logout", { method: "POST" }, false);
  },

  async listSenders(): Promise<Sender[]> {
    const body = await request<unknown>("/api/v1/senders");
    return unwrapItems<Sender>(body);
  },

  async createSender(input: CreateSenderRequest): Promise<Sender> {
    const body = await request<unknown>("/api/v1/senders", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return unwrapSender(body);
  },

  testSender(senderId: string): Promise<SenderTestResponse> {
    return request<SenderTestResponse>(`/api/v1/senders/${encodeURIComponent(senderId)}/test`, {
      method: "POST",
    });
  },

  scheduleCampaign(input: ScheduleCampaignRequest, idempotencyKey: string): Promise<ScheduleCampaignResponse> {
    return request<ScheduleCampaignResponse>("/api/v1/campaigns", {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "Idempotency-Key": idempotencyKey },
    });
  },

  async listEmails(query: EmailListQuery): Promise<PageResult<EmailMessage>> {
    const params = new URLSearchParams();
    if (query.status) params.set("status", query.status);
    if (query.query) params.set("query", query.query);
    if (query.senderId) params.set("senderId", query.senderId);
    if (query.campaignId) params.set("campaignId", query.campaignId);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    const body = await request<unknown>(`/api/v1/emails?${params.toString()}`, {
      signal: query.signal,
    });
    const record = asRecord(body);
    const items = unwrapItems<EmailMessage>(body);
    return {
      items,
      page: typeof record?.page === "number" ? record.page : page,
      pageSize: typeof record?.pageSize === "number" ? record.pageSize : pageSize,
      total: typeof record?.total === "number" ? record.total : items.length,
    };
  },

  slackStatus(): Promise<SlackStatus> {
    return request<SlackStatus>("/api/v1/integrations/slack/status");
  },

  disconnectSlack(): Promise<void> {
    return request<void>("/api/v1/integrations/slack", { method: "DELETE" });
  },
};

export function errorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "Request cancelled.";
  if (error instanceof ApiError) {
    if (error.status === 503) {
      return "Search is temporarily unavailable. Clear the search box to list emails from the database.";
    }
    return error.message;
  }
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}
