/**
 * The single source of configuration. Nothing else in this app reads
 * `process.env` — a constant that should have been an env var is the bug this
 * module exists to prevent.
 *
 * Server-only. `publicConfig()` derives the handful of non-secret facts the
 * browser is allowed to know; the API key itself never crosses that line.
 */
import "server-only";
import { z } from "zod";

export const DEFAULT_BASE_URL = "https://zeus.hooper.gg";

const flag = z
  .enum(["0", "1", "true", "false"])
  .default("0")
  .transform((v) => v === "1" || v === "true");

const schema = z.object({
  HOOPER_API_BASE_URL: z
    .string()
    .url("HOOPER_API_BASE_URL must be a URL, e.g. https://zeus.hooper.gg")
    .default(DEFAULT_BASE_URL)
    .transform((u) => u.replace(/\/+$/, "")),
  // Shape is enforced here only to fail early with a readable message; the
  // API is still the authority on whether a key is live.
  HOOPER_API_KEY: z
    .string()
    .regex(
      /^hk_[a-z]+_[0-9A-Za-z]{43}$/,
      "HOOPER_API_KEY must look like hk_prod_ followed by 43 characters. Copy it from the Hooper Hub, or ask your Hooper contact",
    )
    .optional(),
  HOOPER_GROUP: z
    .string()
    .regex(/^grp_\d+$/, "HOOPER_GROUP must be a grp_ id")
    .optional(),
  HOOPER_WEBHOOK_URL: z.string().url().optional(),
  HOOPER_WEBHOOK_SECRET: z
    .string()
    .regex(
      /^hws_[a-z]+_[0-9A-Za-z]{43}$/,
      "HOOPER_WEBHOOK_SECRET must look like hws_prod_ followed by 43 characters, as POST /v1/webhook_endpoints returned it",
    )
    .optional(),
  HOOPER_MOCK: flag,
  /**
   * `user:password`. Puts every page and the `/v1` proxy behind HTTP basic
   * auth — required when a deployment holds a live key, because this app
   * calls the API with that key on behalf of whoever can load it.
   */
  DEMO_BASIC_AUTH: z
    .string()
    .regex(/^[^:]+:.+$/, "DEMO_BASIC_AUTH must be user:password")
    .optional(),
  /** Set by Vercel on every deployment. */
  VERCEL: z.string().optional(),
});

export type ServerConfig = z.infer<typeof schema> & {
  /** The environment the key names (`prod` for every key Hooper issues). */
  keyEnvironment: string | null;
};

let cached: ServerConfig | null = null;

/** Tests only: forget the parsed environment so the next call re-reads it. */
export function resetConfig(): void {
  cached = null;
}

export function serverConfig(): ServerConfig {
  if (cached) return cached;
  // `HOOPER_API_KEY=` (as .env.example ships it) means unset, not a bad key.
  const set = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== ""));
  const parsed = schema.safeParse(set);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `  ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment — check .env.local\n${detail}`);
  }
  const value = parsed.data;
  // A missing key is only tolerable in mock mode; anywhere else it is a
  // 401 three clicks from now, which is a worse way to learn about it.
  if (!value.HOOPER_MOCK && !value.HOOPER_API_KEY) {
    throw new Error(
      "HOOPER_API_KEY is not set. Either set it in .env.local (see .env.example) " +
        "or run the app on fixtures with HOOPER_MOCK=1.",
    );
  }
  // A deployment with a live key and no password would let anyone on the
  // internet spend that key's credit through the proxy.
  if (value.VERCEL && !value.HOOPER_MOCK && !value.DEMO_BASIC_AUTH) {
    throw new Error(
      "This deployment holds a live HOOPER_API_KEY but no DEMO_BASIC_AUTH. Set DEMO_BASIC_AUTH=user:password " +
        "so only you can use it, or set HOOPER_MOCK=1 for a public demo on fixtures.",
    );
  }
  cached = {
    ...value,
    keyEnvironment: value.HOOPER_API_KEY ? value.HOOPER_API_KEY.split("_")[1] : null,
  };
  return cached;
}

/** Everything the browser may see. Deliberately free of credentials. */
export type PublicConfig = {
  baseUrl: string;
  keyEnvironment: string | null;
  keyPreview: string | null;
  group: string | null;
  webhookUrl: string | null;
  hasWebhookSecret: boolean;
  /** Pages sit behind DEMO_BASIC_AUTH. */
  passwordProtected: boolean;
  mock: boolean;
};

export function publicConfig(): PublicConfig {
  const c = serverConfig();
  return {
    baseUrl: c.HOOPER_API_BASE_URL,
    keyEnvironment: c.keyEnvironment,
    // First segments plus a short tail — enough to tell two keys apart in a
    // screenshot, useless to anyone who sees it.
    keyPreview: c.HOOPER_API_KEY
      ? `${c.HOOPER_API_KEY.slice(0, 8)}…${c.HOOPER_API_KEY.slice(-4)}`
      : null,
    group: c.HOOPER_GROUP ?? null,
    webhookUrl: c.HOOPER_WEBHOOK_URL ?? null,
    hasWebhookSecret: Boolean(c.HOOPER_WEBHOOK_SECRET),
    passwordProtected: Boolean(c.DEMO_BASIC_AUTH),
    mock: c.HOOPER_MOCK,
  };
}
