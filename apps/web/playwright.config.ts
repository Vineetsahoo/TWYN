import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests: the real API (in-memory store, fake twin, no background simulator) and the
 * Vite dev server, driven by Chromium. Run with `npm run e2e` from apps/web.
 *
 * The API needs its Python dependencies installed (cd apps/api && pip install -e ".[dev]").
 * Set PLAYWRIGHT_CHROMIUM_PATH to use a Chromium that is already installed.
 */
const API_PORT = 8765;
const WEB_PORT = 5174;
const chromium = process.env.PLAYWRIGHT_CHROMIUM_PATH;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
    launchOptions: chromium ? { executablePath: chromium } : undefined,
  },
  webServer: [
    {
      command: `python -m uvicorn app.main:app --port ${API_PORT}`,
      cwd: "../api",
      url: `http://localhost:${API_PORT}/readyz`,
      reuseExistingServer: false,
      env: {
        TWYN_RUN_SIMULATOR: "false",
        TWYN_RUN_SLA_WORKER: "false",
        TWYN_CORS_ORIGINS: `http://localhost:${WEB_PORT}`,
        TWYN_AGENT_TOKEN: "e2e-agent-token",
        TWYN_LOG_LEVEL: "warning",
      },
    },
    {
      command: `npx vite --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
      env: {
        VITE_API_BASE_URL: `http://localhost:${API_PORT}`,
        VITE_WS_URL: `ws://localhost:${API_PORT}`,
      },
    },
  ],
});
