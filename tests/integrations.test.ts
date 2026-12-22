import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BRAVE_ENV_KEY, saveWebSearchConfig, webSearchConfig } from "@/db/repositories/integrations";

describe("web search integration",()=>{
 it("mirrors a Brave key into .env without disturbing other lines, and removes it again",()=>{
  const file=process.env.TEXTSTUDIO_ENV_FILE!;writeFileSync(file,"DATABASE_URL=file:./x.sqlite\n");
  saveWebSearchConfig({provider:"brave",apiKey:"first$&"});
  expect(readFileSync(file,"utf8")).toBe("DATABASE_URL=file:./x.sqlite\n\n# Brave Search (saved from Settings → Integrations)\nTEXTSTUDIO_BRAVE_API_KEY=first$&\n");
  saveWebSearchConfig({provider:"brave",apiKey:"second"});
  expect(readFileSync(file,"utf8")).toContain("TEXTSTUDIO_BRAVE_API_KEY=second\n");expect(webSearchConfig()).toEqual({provider:"brave",apiKey:"second"});
  process.env[BRAVE_ENV_KEY]="edited-by-hand";expect(webSearchConfig()?.apiKey).toBe("edited-by-hand");
  saveWebSearchConfig(null);
  expect(readFileSync(file,"utf8")).toBe("DATABASE_URL=file:./x.sqlite\n");expect(webSearchConfig()).toBeNull();
 });
 it("leaves .env alone for other providers and clears stale Brave keys on switch or delete",()=>{
  const file=process.env.TEXTSTUDIO_ENV_FILE!;writeFileSync(file,"A=1\n");
  saveWebSearchConfig({provider:"tavily",apiKey:"tv"});
  expect(readFileSync(file,"utf8")).toBe("A=1\n");expect(webSearchConfig()).toEqual({provider:"tavily",apiKey:"tv"});
  saveWebSearchConfig({provider:"brave",apiKey:"br"});
  expect(readFileSync(file,"utf8")).toContain("TEXTSTUDIO_BRAVE_API_KEY=br\n");
  saveWebSearchConfig({provider:"tavily",apiKey:"tv2"});
  expect(readFileSync(file,"utf8")).not.toContain("TEXTSTUDIO_BRAVE_API_KEY");
  expect(process.env[BRAVE_ENV_KEY]).toBeUndefined();
  saveWebSearchConfig(null);
  // A stale process.env key (as from Docker env_file after restart) does not resurrect a removed key.
  process.env[BRAVE_ENV_KEY]="stale-docker-env";
  expect(webSearchConfig()).toBeNull();
  // Re-adding it manually to .env activates it again.
  writeFileSync(file,"A=1\nTEXTSTUDIO_BRAVE_API_KEY=manual-key\n");
  expect(webSearchConfig()).toEqual({provider:"brave",apiKey:"manual-key"});
  delete process.env[BRAVE_ENV_KEY];
  saveWebSearchConfig(null);
 });
});
