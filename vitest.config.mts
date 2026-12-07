import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // Mirrors the `@/*` alias in tsconfig.json, which Next understands natively
  // and the test runner does not.
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/stubs/server-only.ts", import.meta.url)),
    },
  },
  // tsconfig sets jsx: "preserve" for Next; the test runner needs it compiled.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    // Most suites are pure functions and run in node; the hook regression test
    // opts into a DOM per-file with `@vitest-environment happy-dom`.
    environment: "node",
    // Talks to a real stack; runs only under `yarn test:integration`.
    exclude: [...configDefaults.exclude, "tests/integration/**"],
  },
});
