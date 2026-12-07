/**
 * The browser proxy, in live mode, against a stubbed API: what it forwards,
 * what it refuses, and the headers it adds.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfig } from "../lib/env";
import { GET, POST } from "../app/api/hooper/[...path]/route";

const KEY = `hk_prod_${"A".repeat(43)}`;
let sent: { url: string; headers: Record<string, string> }[] = [];

beforeEach(() => {
  vi.stubEnv("HOOPER_API_KEY", KEY);
  vi.stubEnv("HOOPER_MOCK", "0");
  vi.stubEnv("VERCEL", "");
  resetConfig();
  sent = [];
  vi.stubGlobal("fetch", async (url: URL, init: { headers: Record<string, string> }) => {
    sent.push({ url: String(url), headers: init.headers });
    return new Response(JSON.stringify({ object: "upload", id: "up_1" }), { status: 201 });
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetConfig();
});

const call = (handler: typeof GET, method: string, path: string, init: { origin?: string; body?: unknown } = {}) =>
  handler(
    new NextRequest(`http://localhost:3001/api/hooper/${path}`, {
      method,
      headers: { "content-type": "application/json", ...(init.origin ? { origin: init.origin } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
    { params: Promise.resolve({ path: path.split("/") }) },
  );

describe("the /v1 proxy", () => {
  it("creates an upload with the page's origin, so the browser can read the final PUT", async () => {
    await call(POST, "POST", "uploads", { origin: "https://demo.example.com", body: { content_type: "video/mp4", size: 10 } });
    expect(sent[0].headers.Origin).toBe("https://demo.example.com");
  });

  it("falls back to its own origin when the request has none", async () => {
    await call(POST, "POST", "uploads", { body: { content_type: "video/mp4", size: 10 } });
    expect(sent[0].headers.Origin).toBe("http://localhost:3001");
  });

  it("sends no Origin anywhere else", async () => {
    await call(GET, "GET", "balance", { origin: "https://demo.example.com" });
    expect(sent[0].headers.Origin).toBeUndefined();
  });

  it("sends the key, except to the public endpoints", async () => {
    await call(GET, "GET", "balance");
    await call(GET, "GET", "pricing");
    expect(sent[0].headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(sent[1].headers.Authorization).toBeUndefined();
    expect(sent[1].url).toBe("https://zeus.hooper.gg/v1/pricing");
  });

  it("accepts a /v1 prefix", async () => {
    await call(GET, "GET", "v1/balance");
    expect(sent[0].url).toBe("https://zeus.hooper.gg/v1/balance");
  });

  it("refuses an endpoint it doesn't document, without calling the API", async () => {
    const response = await call(GET, "GET", "admin/users");
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("route_not_proxied");
    expect(sent).toHaveLength(0);
  });
});
