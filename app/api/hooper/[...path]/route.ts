/**
 * The server-side proxy. Every `/v1` call the browser makes goes through here
 * so the API key stays on the server.
 *
 * It is deliberately thin: it forwards documented endpoints only, injects the
 * credential, returns the upstream status and body verbatim, and copies the
 * headers a developer cares about. Nothing is interpreted, so a 402 or a 429
 * arrives in the browser exactly as Hooper wrote it.
 *
 * Your own integration shouldn't need a generic proxy like this: expose the
 * few actions your product needs, and call `lib/hooper/client.ts` from them.
 */
import { NextRequest, NextResponse } from "next/server";
import { exchange, INTERESTING_HEADERS, type Method } from "@/lib/hooper/client";
import { handleMock } from "@/lib/hooper/mock";
import { isDocumentedRoute, isPublicRoute } from "@/lib/hooper/routes";
import { serverConfig } from "@/lib/env";

export const dynamic = "force-dynamic";

const errorEnvelope = (status: number, type: string, code: string, message: string) =>
  NextResponse.json({ error: { type, code, message } }, { status });

async function proxy(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  // `/api/hooper/v1/...` works too, so a script or curl can use this app as
  // its HOOPER_API_BASE_URL (handy against the mock).
  const segments = path[0] === "v1" ? path.slice(1) : path;
  const suffix = `/${segments.join("/")}`;
  const method = req.method as Method;
  const query = req.nextUrl.searchParams;

  if (!isDocumentedRoute(method, suffix)) {
    return errorEnvelope(
      404,
      "invalid_request_error",
      "route_not_proxied",
      `This demo doesn't forward ${method} /v1${suffix}.`,
    );
  }

  let body: unknown;
  if (method === "POST" || method === "PUT") {
    const text = await req.text();
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        return errorEnvelope(400, "invalid_request_error", "invalid_json", "Body is not JSON");
      }
    }
  }

  const idempotencyKey = req.headers.get("Idempotency-Key") ?? undefined;

  if (serverConfig().HOOPER_MOCK) {
    const mock = handleMock(method, suffix, query, body, idempotencyKey);
    const response = NextResponse.json(mock.body, { status: mock.status });
    response.headers.set("request-id", `req_mock${Date.now().toString(16)}`);
    for (const [key, value] of Object.entries(mock.headers ?? {})) {
      response.headers.set(key, value);
    }
    response.headers.set("x-demo-mock", "1");
    return response;
  }

  let result;
  try {
    result = await exchange({
      method,
      path: suffix,
      query: Object.fromEntries(query.entries()),
      body,
      idempotencyKey,
      auth: !isPublicRoute(method, suffix),
      // The browser PUTs the file to the upload URL, so storage must answer
      // this page's origin. A browser sends Origin on every POST.
      origin: suffix === "/uploads" ? (req.headers.get("origin") ?? req.nextUrl.origin) : undefined,
    });
  } catch (error) {
    // The upstream was unreachable — a wrong HOOPER_API_BASE_URL, or no
    // network. Report it in the same envelope as every other failure so the
    // UI can render it instead of showing a blank 500.
    return NextResponse.json(
      {
        error: {
          type: "api_error",
          code: "connection_failed",
          message: `Could not reach ${serverConfig().HOOPER_API_BASE_URL}. Check HOOPER_API_BASE_URL in .env.local and your network.`,
          detail: error instanceof Error ? error.message : String(error),
        },
      },
      { status: 502 },
    );
  }

  const response = NextResponse.json(result.responseBody, { status: result.status });
  for (const name of INTERESTING_HEADERS) {
    const value = result.responseHeaders[name];
    if (value) response.headers.set(name, value);
  }
  // Lets the wire panel show the real upstream URL, not this proxy's path.
  response.headers.set("x-demo-target", result.url);
  response.headers.set("x-demo-duration-ms", String(result.durationMs));
  return response;
}

export const GET = proxy;
export const POST = proxy;
export const DELETE = proxy;
