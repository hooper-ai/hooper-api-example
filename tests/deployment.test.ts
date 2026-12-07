/**
 * A deployed copy calls Hooper with your key for whoever loads it. These pin
 * the two guards: a Vercel deployment with a live key refuses to start
 * without a password, and the password covers everything but the webhook.
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetConfig, serverConfig } from "../lib/env";
import { config as middlewareConfig, middleware } from "../middleware";

const KEY = `hk_prod_${"A".repeat(43)}`;

afterEach(() => {
  vi.unstubAllEnvs();
  resetConfig();
});

function env(values: Record<string, string | undefined>) {
  for (const name of ["HOOPER_API_KEY", "HOOPER_MOCK", "DEMO_BASIC_AUTH", "VERCEL", "HOOPER_API_BASE_URL"]) {
    vi.stubEnv(name, values[name] as string);
  }
  resetConfig();
}

describe("serverConfig on Vercel", () => {
  it("refuses a live key without DEMO_BASIC_AUTH", () => {
    env({ VERCEL: "1", HOOPER_API_KEY: KEY });
    expect(() => serverConfig()).toThrow(/DEMO_BASIC_AUTH/);
  });

  it("starts with a password, or on fixtures", () => {
    env({ VERCEL: "1", HOOPER_API_KEY: KEY, DEMO_BASIC_AUTH: "me:secret" });
    expect(serverConfig().keyEnvironment).toBe("prod");
    env({ VERCEL: "1", HOOPER_MOCK: "1" });
    expect(serverConfig().HOOPER_MOCK).toBe(true);
  });

  it("reads an empty value as unset, as .env.example ships the key", () => {
    env({ HOOPER_MOCK: "1", HOOPER_API_KEY: "" });
    expect(serverConfig().HOOPER_API_KEY).toBeUndefined();
  });

  it("defaults to the production API", () => {
    env({ HOOPER_API_KEY: KEY });
    expect(serverConfig().HOOPER_API_BASE_URL).toBe("https://zeus.hooper.gg");
  });
});

describe("middleware", () => {
  const request = (auth?: string) =>
    new NextRequest("https://demo.example.com/sessions", auth ? { headers: { authorization: auth } } : undefined);
  const basic = (credentials: string) => `Basic ${btoa(credentials)}`;

  it("lets everything through when no password is set", () => {
    env({});
    expect(middleware(request()).status).toBe(200);
  });

  it("asks for the password, and accepts only the right one", () => {
    env({ DEMO_BASIC_AUTH: "me:secret" });
    expect(middleware(request()).status).toBe(401);
    expect(middleware(request(basic("me:wrong"))).status).toBe(401);
    expect(middleware(request("Basic !!!not-base64")).status).toBe(401);
    expect(middleware(request(basic("me:secret"))).headers.get("x-middleware-next")).toBe("1");
  });

  it("never covers the webhook receiver, which Hooper must reach", () => {
    const matcher = new RegExp(`^${middlewareConfig.matcher[0]}$`);
    expect(matcher.test("/api/webhooks/hooper")).toBe(false);
    expect(matcher.test("/api/hooper/balance")).toBe(true);
    expect(matcher.test("/api/replay-event")).toBe(true);
    expect(matcher.test("/")).toBe(true);
  });
});
