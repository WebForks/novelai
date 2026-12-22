import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { compileRequest, demoModel } from "@/lib/ai/provider";

declare global { var textStudioDb: Database.Database | undefined }

describe("AI connection contracts", () => {
  let directory = "";
  afterEach(() => {
    globalThis.textStudioDb?.close();
    delete globalThis.textStudioDb;
    delete process.env.DATABASE_URL;
    vi.resetModules();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("persists credentials without returning them and enforces revisions", async () => {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-ai-"));
    process.env.DATABASE_URL = `file:${path.join(directory, "connections.sqlite")}`;
    const repository = await import("@/db/repositories/ai-settings");
    const created = repository.createConnection({ name: "Local", kind: "llamacpp", baseUrl: "127.0.0.1:8080", apiKey: "secret", enabled: true });
    expect(created).toMatchObject({ baseUrl: "http://127.0.0.1:8080/v1", hasApiKey: true, revision: 0 });
    expect(created).not.toHaveProperty("apiKey");
    expect(repository.getConnectionSecret(created.id)?.apiKey).toBe("secret");
    const updated = repository.updateConnection(created.id, { name: "Local model", expectedRevision: 0 });
    expect(updated.revision).toBe(1);
    expect(() => repository.updateConnection(created.id, { name: "stale", expectedRevision: 0 })).toThrow("REVISION_CONFLICT");
  });

  it("maps backend-specific controls and rejects unapproved options", () => {
    const request = { kind: "generation" as const, messages: [], settings: { outputLimit: 900, topK: 0, repetitionPenalty: 1.1, backendOptions: { dry_multiplier: 0.8, unsafe_option: true } } };
    const llama = compileRequest({ ...request, model: { ...demoModel, id: "llama", backendKind: "llamacpp", maxOutputTokens: 512 } });
    expect(llama).toMatchObject({ path: "chat/completions", body: { max_tokens: 512, top_k: 0, repeat_penalty: 1.1, dry_multiplier: 0.8 } });
    expect(llama.body).not.toHaveProperty("unsafe_option");
    const vllm = compileRequest({ ...request, model: { ...demoModel, id: "vllm", backendKind: "vllm", maxOutputTokens: 1024 } });
    expect(vllm.body).toMatchObject({ max_completion_tokens: 900, top_k: -1, repetition_penalty: 1.1 });
    expect(vllm.body).not.toHaveProperty("dry_multiplier");
    const router = compileRequest({ ...request, model: { ...demoModel, id: "router", backendKind: "openrouter", maxOutputTokens: 1024 } });
    expect(router.body).toMatchObject({ max_tokens: 900, repetition_penalty: 1.1, provider: { require_parameters: true } });
    expect(router.body).not.toHaveProperty("top_k");
    const nano = compileRequest({ ...request, settings: { ...request.settings, topK: 40 }, model: { ...demoModel, id: "nano", backendKind: "nanogpt", maxOutputTokens: 512 } });
    expect(nano.body).toMatchObject({ model: "nano", max_tokens: 512, top_k: 40, repetition_penalty: 1.1 });
    expect(nano.body).not.toHaveProperty("provider");
    expect(nano.body).not.toHaveProperty("dry_multiplier");
  });

  it("validates response preferences while discarding legacy speech settings", async () => {
    const { appSettingsSchema } = await import("@/domain/ai");
    const settings = appSettingsSchema.parse({ ai: { streamDelayMs: 1000 }, tts: { volume: 1.1, speakInputs: true } });
    expect(settings.ai.streamDelayMs).toBe(1000);
    expect(settings).not.toHaveProperty("tts");
    expect(() => appSettingsSchema.parse({ ai: { streamDelayMs: 1001 } })).toThrow();
  });
});
