import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The smoke run builds the app and serves it on its own port with a throwaway
// database and the local provider selected, so new stories use the offline Demo
// model: no user data is touched and no paid API is called. The local endpoint and
// model list are blanked because Next would otherwise fill them in from .env.
const port = 3100;
const database = path.join(mkdtempSync(path.join(tmpdir(), "text-studio-e2e-")), "e2e.sqlite");

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  // Requests a service worker handles bypass page.route, which most tests use to fake a lost connection, so the worker is blocked
  // except in the test of the offline screen it exists for.
  use: { baseURL: `http://127.0.0.1:${port}`, viewport: { width: 1440, height: 900 }, serviceWorkers: "block" },
  webServer: {
    command: `npm run build && npx next start --hostname 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}/stories`,
    timeout: 240_000,
    reuseExistingServer: false,
    env: { DATABASE_URL: `file:${database}`, TEXTSTUDIO_AI_PROVIDER: "local", TEXTSTUDIO_AI_BASE_URL: "", TEXTSTUDIO_AI_MODELS_JSON: "" },
  },
});
