import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

/** Unit tests for the dashboard's logic. Pages are covered by Playwright in e2e/. */
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { include: ["tests/**/*.test.ts"], environment: "node", setupFiles: "tests/setup.ts", restoreMocks: true },
});
