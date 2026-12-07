/**
 * The typed `/v1` client. Server-side only — it holds the API key.
 *
 * Copy this file into your own backend and it works unchanged: it is fetch
 * plus the conventions worth honouring:
 *   - the `{ error: { type, code, message, param } }` envelope;
 *   - `Request-Id` on every response (quote it to support);
 *   - an `Idempotency-Key` on every POST that creates something;
 *   - retries only where they are safe: GETs, DELETEs and keyed POSTs, on
 *     429 (honouring `Retry-After`) and 5xx.
 *
 * Reference: https://developer.hooper.gg/api-reference
 */
import "server-only";
import { serverConfig } from "../env";
import type {
  ApiErrorBody,
  ApiEvent,
  Balance,
  CreateGroupBody,
  CreateSessionBody,
  CreateShotCorrectionBody,
  DeletedObject,
  Group,
  GroupFields,
  Highlight,
  ListEnvelope,
  Player,
  Pricing,
  Session,
  Shot,
  ShotCorrection,
  Stats,
  Upload,
  UsageEvent,
  WebhookEndpoint,
  WebhookTestResult,
} from "./types";

/** Identifies this sample's traffic to Hooper. Name your own integration the same way. */
export const USER_AGENT = "hooper-api-example/1.0.0 (+https://github.com/hooper-ai/hooper-api-example)";

/** Response headers worth showing a developer. Lowercase — fetch normalizes. */
export const INTERESTING_HEADERS = [
  "request-id",
  "x-hooper-cost-cents",
  "x-hooper-balance-cents",
  "idempotent-replayed",
  "retry-after",
  "www-authenticate",
] as const;

/** One complete HTTP exchange, for the wire panel. */
export type Exchange = {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody: unknown;
  status: number;
  responseBody: unknown;
  responseHeaders: Record<string, string>;
  durationMs: number;
};

export class HooperApiError extends Error {
  readonly status: number;
  readonly body: ApiErrorBody;
  readonly requestId: string | null;

  constructor(status: number, body: ApiErrorBody, requestId: string | null) {
    super(body?.error?.message ?? `Hooper API error ${status}`);
    this.name = "HooperApiError";
    this.status = status;
    this.body = body;
    this.requestId = requestId;
  }

  get type() {
    return this.body.error.type;
  }

  get code() {
    return this.body.error.code;
  }

  get param() {
    return this.body.error.param ?? null;
  }
}

function isErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof (value as ApiErrorBody).error?.code === "string"
  );
}

export type Method = "GET" | "POST" | "DELETE" | "PUT";

export type RequestOptions = {
  method?: Method;
  path: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  idempotencyKey?: string;
  /** `GET /v1/pricing` and `GET /v1/stats` are public: no key is sent. */
  auth?: boolean;
  /**
   * `POST /v1/uploads` only: the origin of the page that will PUT the file.
   * Storage answers that page's requests only if the upload was created with
   * its origin; created without one, a browser reads the final PUT as a
   * network error although the file is stored.
   */
  origin?: string;
};

/**
 * One request, returning the whole exchange rather than just the payload.
 * Nothing throws here, and nothing retries — the caller decides whether a
 * non-2xx is exceptional (the UI wants to render 402s and 429s, not crash).
 */
export async function exchange(options: RequestOptions): Promise<Exchange> {
  const config = serverConfig();
  const url = new URL(`${config.HOOPER_API_BASE_URL}/v1${options.path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }

  const requestHeaders: Record<string, string> = { "User-Agent": USER_AGENT };
  if (options.auth !== false) requestHeaders.Authorization = `Bearer ${config.HOOPER_API_KEY ?? ""}`;
  if (options.body !== undefined) requestHeaders["Content-Type"] = "application/json";
  if (options.idempotencyKey) requestHeaders["Idempotency-Key"] = options.idempotencyKey;
  if (options.origin) requestHeaders.Origin = options.origin;

  const started = Date.now();
  const response = await fetch(url, {
    method: options.method ?? "GET",
    headers: requestHeaders,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: "no-store",
  });
  const durationMs = Date.now() - started;

  const text = await response.text();
  let responseBody: unknown = text;
  try {
    responseBody = text ? JSON.parse(text) : null;
  } catch {
    /* leave it as text — a proxy or gateway error page */
  }

  const responseHeaders: Record<string, string> = {};
  for (const name of INTERESTING_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) responseHeaders[name] = value;
  }

  // The key never leaves this process, and certainly never reaches the wire
  // panel — the browser gets this object.
  const shownHeaders = { ...requestHeaders };
  if (shownHeaders.Authorization) shownHeaders.Authorization = "Bearer hk_…redacted";

  return {
    method: options.method ?? "GET",
    url: url.toString(),
    requestHeaders: shownHeaders,
    requestBody: options.body ?? null,
    status: response.status,
    responseBody,
    responseHeaders,
    durationMs,
  };
}

/** Retrying is safe for reads, deletes, and a POST that carries an Idempotency-Key. */
function isRetrySafe(options: RequestOptions): boolean {
  const method = options.method ?? "GET";
  return method === "GET" || method === "DELETE" || Boolean(options.idempotencyKey);
}

function retryDelayMs(result: Exchange, attempt: number): number {
  const retryAfter = Number(result.responseHeaders["retry-after"]);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter, 60) * 1000;
  return Math.min(500 * 2 ** attempt, 8000) + Math.floor(Math.random() * 250);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Same request, with safe retries, and a non-2xx thrown as a typed error. */
export async function request<T>(options: RequestOptions, { maxRetries = 2 } = {}): Promise<T> {
  let attempt = 0;
  for (;;) {
    const result = await exchange(options);
    const retryable = result.status === 429 || result.status >= 500;
    if (retryable && attempt < maxRetries && isRetrySafe(options)) {
      await sleep(retryDelayMs(result, attempt));
      attempt += 1;
      continue;
    }
    if (result.status < 200 || result.status >= 300) {
      const body = isErrorBody(result.responseBody)
        ? result.responseBody
        : ({
            error: {
              type: "api_error",
              code: "unexpected_response",
              message: `Unexpected ${result.status} from ${result.url}`,
            },
          } as ApiErrorBody);
      throw new HooperApiError(result.status, body, result.responseHeaders["request-id"] ?? null);
    }
    return result.responseBody as T;
  }
}

type Page = { limit?: number; starting_after?: string };
type Offset = { limit?: number; offset?: number };

// ---------------------------------------------------------------------------
// Typed surface — one entry per documented endpoint
// ---------------------------------------------------------------------------

export const hooper = {
  uploads: {
    /**
     * Free. `size` is the file's exact length in bytes. Pass `origin` when a
     * browser will send the file: the page's origin, e.g. https://example.com.
     */
    create: (body: { content_type: string; size: number; filename?: string }, origin?: string) =>
      request<Upload>({ method: "POST", path: "/uploads", body, origin }),
  },
  sessions: {
    /** Always pass an idempotency key — your own game id works well. */
    create: (body: CreateSessionBody, idempotencyKey: string) =>
      request<Session>({ method: "POST", path: "/sessions", body, idempotencyKey }),
    get: (id: string) => request<Session>({ path: `/sessions/${id}` }),
    list: (query: Page & { status?: string; group?: string } = {}) =>
      request<ListEnvelope<Session>>({ path: "/sessions", query }),
    /** Only a `processed` or `failed` session. Nothing is refunded. */
    delete: (id: string) => request<DeletedObject>({ method: "DELETE", path: `/sessions/${id}` }),
    // A session embeds the first 100 of each; these page the rest.
    highlights: (id: string, query: Offset = {}) =>
      request<ListEnvelope<Highlight>>({ path: `/sessions/${id}/highlights`, query }),
    /** `deleted: true` lists only the shots set aside (and nothing else). */
    shots: (id: string, query: Offset & { deleted?: boolean } = {}) =>
      request<ListEnvelope<Shot>>({ path: `/sessions/${id}/shots`, query }),
    players: (id: string) => request<ListEnvelope<Player>>({ path: `/sessions/${id}/players` }),
  },
  shotCorrections: {
    /** One key per reviewer decision, such as your own operation id. 600/min. */
    create: (sessionId: string, shotId: string, body: CreateShotCorrectionBody, idempotencyKey: string) =>
      request<ShotCorrection>({
        method: "POST",
        path: `/sessions/${sessionId}/shots/${shotId}/corrections`,
        body,
        idempotencyKey,
      }),
    list: (sessionId: string, shotId: string, query: Offset = {}) =>
      request<ListEnvelope<ShotCorrection>>({
        path: `/sessions/${sessionId}/shots/${shotId}/corrections`,
        query,
      }),
  },
  groups: {
    create: (body: CreateGroupBody, idempotencyKey: string) =>
      request<Group>({ method: "POST", path: "/groups", body, idempotencyKey }),
    /** `linked: false` lists the groups you could link instead. */
    list: (query: Offset & { linked?: boolean } = {}) =>
      request<ListEnvelope<Group>>({ path: "/groups", query }),
    get: (id: string) => request<Group>({ path: `/groups/${id}` }),
    /** Only the fields sent change; `null` clears one; `metadata` merges per key. */
    update: (id: string, body: GroupFields) =>
      request<Group>({ method: "POST", path: `/groups/${id}`, body }),
    delete: (id: string) => request<DeletedObject>({ method: "DELETE", path: `/groups/${id}` }),
    link: (id: string) => request<Group>({ method: "POST", path: `/groups/${id}/link` }),
    unlink: (id: string) => request<Group>({ method: "POST", path: `/groups/${id}/unlink` }),
  },
  balance: {
    get: () => request<Balance>({ path: "/balance" }),
  },
  usage: {
    list: (
      query: Page & {
        status?: UsageEvent["status"];
        api_key?: string;
        "created[gte]"?: number;
        "created[lte]"?: number;
      } = {},
    ) => request<ListEnvelope<UsageEvent>>({ path: "/usage", query }),
  },
  /** Public: no key needed. The list price, trial, limits and region fees. */
  pricing: {
    get: () => request<Pricing>({ path: "/pricing", auth: false }),
  },
  /** Public: no key needed. Hooper-wide totals. */
  stats: {
    get: () => request<Stats>({ path: "/stats", auth: false }),
  },
  webhookEndpoints: {
    create: (body: { url: string; enabled_events?: string[]; description?: string }) =>
      request<WebhookEndpoint>({ method: "POST", path: "/webhook_endpoints", body }),
    list: () => request<ListEnvelope<WebhookEndpoint>>({ path: "/webhook_endpoints" }),
    get: (id: string) => request<WebhookEndpoint>({ path: `/webhook_endpoints/${id}` }),
    delete: (id: string) =>
      request<DeletedObject>({ method: "DELETE", path: `/webhook_endpoints/${id}` }),
    test: (id: string) =>
      request<WebhookTestResult>({ method: "POST", path: `/webhook_endpoints/${id}/test` }),
  },
  events: {
    /** Newest first. The durable record of every webhook: use it to catch up. */
    list: (query: Page & { type?: string; session?: string; "created[gte]"?: number } = {}) =>
      request<ListEnvelope<ApiEvent>>({ path: "/events", query }),
    get: (id: string) => request<ApiEvent>({ path: `/events/${id}` }),
  },
};
