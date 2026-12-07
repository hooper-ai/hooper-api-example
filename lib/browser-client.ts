/**
 * Browser-side calls. Everything goes to `/api/hooper/*`, which is this app's
 * server proxy — the API key lives there and never reaches this code.
 *
 * Each call returns the full exchange so the wire panel can show exactly what
 * went over the network, including the response headers Hooper sets.
 */
import type { ApiErrorBody } from "./hooper/types";

export type BrowserExchange = {
  method: string;
  /** The upstream `/v1` URL, reported by the proxy. */
  url: string;
  path: string;
  requestBody: unknown;
  requestHeaders: Record<string, string>;
  status: number;
  responseBody: unknown;
  responseHeaders: Record<string, string>;
  durationMs: number;
  at: number;
};

export type CallResult<T> = {
  ok: boolean;
  status: number;
  data: T | null;
  error: ApiErrorBody["error"] | null;
  exchange: BrowserExchange;
};

const SHOWN_HEADERS = [
  "request-id",
  "x-hooper-cost-cents",
  "x-hooper-balance-cents",
  "idempotent-replayed",
  "retry-after",
  "x-demo-mock",
];

export async function callApi<T = unknown>(
  method: "GET" | "POST" | "DELETE" | "PUT",
  path: string,
  options: {
    body?: unknown;
    query?: Record<string, string | number | undefined | null>;
    idempotencyKey?: string;
  } = {},
): Promise<CallResult<T>> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const suffix = search.toString() ? `?${search}` : "";

  const requestHeaders: Record<string, string> = {};
  if (options.body !== undefined) requestHeaders["Content-Type"] = "application/json";
  if (options.idempotencyKey) requestHeaders["Idempotency-Key"] = options.idempotencyKey;

  const started = Date.now();
  const response = await fetch(`/api/hooper${path}${suffix}`, {
    method,
    headers: requestHeaders,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const localDuration = Date.now() - started;

  let responseBody: unknown = null;
  const text = await response.text();
  try {
    responseBody = text ? JSON.parse(text) : null;
  } catch {
    responseBody = text;
  }

  const responseHeaders: Record<string, string> = {};
  for (const name of SHOWN_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) responseHeaders[name] = value;
  }

  const upstream = response.headers.get("x-demo-target");
  const upstreamDuration = response.headers.get("x-demo-duration-ms");

  const exchange: BrowserExchange = {
    method,
    url: upstream ?? `\${HOOPER_API_BASE_URL}/v1${path}${suffix}`,
    path: `${path}${suffix}`,
    requestBody: options.body ?? null,
    requestHeaders: {
      Authorization: "Bearer $HOOPER_API_KEY",
      ...requestHeaders,
    },
    status: response.status,
    responseBody,
    responseHeaders,
    durationMs: upstreamDuration ? Number(upstreamDuration) : localDuration,
    at: Date.now(),
  };

  const isError = response.status < 200 || response.status >= 300;
  const errorBody =
    isError && typeof responseBody === "object" && responseBody !== null && "error" in responseBody
      ? (responseBody as ApiErrorBody).error
      : null;

  return {
    ok: !isError,
    status: response.status,
    data: isError ? null : (responseBody as T),
    error: errorBody,
    exchange,
  };
}

/** The curl that reproduces an exchange, with the key left as a shell var. */
export function toCurl(exchange: BrowserExchange): string {
  const lines = [`curl -X ${exchange.method} '${exchange.url}'`];
  for (const [name, value] of Object.entries(exchange.requestHeaders)) {
    lines.push(`  -H '${name}: ${value}'`);
  }
  if (exchange.requestBody !== null && exchange.requestBody !== undefined) {
    lines.push(`  -d '${JSON.stringify(exchange.requestBody)}'`);
  }
  return lines.join(" \\\n");
}
