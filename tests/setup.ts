import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach } from "vitest";

// The DB client opens DATABASE_URL at import time and falls back to the real
// ./text-studio.sqlite. Point every test file (and any test that clears the
// variable) at a throwaway database so the suite never touches user data.
const fallback = `file:${path.join(mkdtempSync(path.join(tmpdir(), "text-studio-vitest-")), "test.sqlite")}`;
process.env.DATABASE_URL ||= fallback;
// Saving a Brave key writes to .env; keep the suite away from the real one.
process.env.TEXTSTUDIO_ENV_FILE ||= path.join(path.dirname(fallback.replace(/^file:/, "")), ".env");
beforeEach(() => { process.env.DATABASE_URL ||= fallback; });
