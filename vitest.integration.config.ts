import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

/**
 * `yarn test:integration` — the suite in tests/integration, against a real
 * Hooper stack. It reads the same `.env.local` as the app, so it talks to
 * whatever HOOPER_API_BASE_URL / HOOPER_API_KEY point at. See
 * tests/integration/README.md.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/stubs/server-only.ts", import.meta.url)),
    },
  },
  test: {
    include: ["tests/integration/**/*.integration.test.ts"],
    environment: "node",
    // Real network calls: a submit probes the source URL before answering.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // The steps share one account's balance, so they run one at a time.
    fileParallelism: false,
    env: loadEnv("", process.cwd(), ""),
  },
});
