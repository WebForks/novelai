import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateDatabase } from "@/db/schema-migrations";
import { modelProfileSchema } from "@/domain/ai";

const environmentKeys = [
  "TEXTSTUDIO_AI_PROVIDER", "TEXTSTUDIO_AI_BASE_URL", "TEXTSTUDIO_AI_API_KEY", "TEXTSTUDIO_AI_MODELS_JSON",
  "TEXTSTUDIO_NANOGPT_API_KEY", "TEXTSTUDIO_NANOGPT_BASE_URL", "TEXTSTUDIO_NANOGPT_MODELS_JSON",
  "TEXTSTUDIO_OPENROUTER_API_KEY", "TEXTSTUDIO_OPENROUTER_MODELS_JSON",
  "TEXTSTUDIO_REFUSELESS_API_KEY", "TEXTSTUDIO_REFUSELESS_BASE_URL", "TEXTSTUDIO_REFUSELESS_MODELS_JSON",
];

describe("environment AI configuration", () => {
  let database: Database.Database;
  beforeEach(() => {
    for (const key of environmentKeys) vi.stubEnv(key, "");
    database = new Database(":memory:");
    database.pragma("foreign_keys = ON");
    migrateDatabase(database);
  });
  afterEach(() => { database.close(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

  it("adds the single Refuseless model alongside the existing local provider on restart", async () => {
    vi.stubEnv("TEXTSTUDIO_AI_PROVIDER", "local");
    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", '["local-model"]');
    migrateDatabase(database);
    const before = database.prepare("SELECT * FROM ai_connections").all();
    const { REFUSELESS_MODEL } = await import("@/domain/refuseless");
    vi.stubEnv("TEXTSTUDIO_REFUSELESS_API_KEY", "refuseless-test-key");
    vi.stubEnv("TEXTSTUDIO_REFUSELESS_MODELS_JSON", JSON.stringify([REFUSELESS_MODEL]));
    migrateDatabase(database);
    migrateDatabase(database);
    expect(database.prepare("SELECT * FROM ai_connections WHERE kind='llamacpp'").all()).toEqual(before);
    expect(database.prepare("SELECT name,base_url,api_key FROM ai_connections WHERE kind='refuseless'").all()).toEqual([
      { name: "Refuseless", base_url: "https://api.refuseless.com/v1", api_key: "refuseless-test-key" },
    ]);
    expect(database.prepare("SELECT model_id,context_tokens,max_output_tokens FROM ai_models m JOIN ai_connections c ON c.id=m.connection_id WHERE c.kind='refuseless'").all()).toEqual([
      { model_id: REFUSELESS_MODEL.id, context_tokens: 1_048_576, max_output_tokens: 131_072 },
    ]);
  });

  it("adds models on restart without changing stories, defaults, manual models, or unchanged UI edits", () => {
    const connectionId = "9265d008-cfb4-43a7-9e14-1fed16d9a5a1";
    database.prepare("INSERT INTO ai_connections (id,name,kind,base_url,api_key,created_at,updated_at) VALUES (?,'llama.cpp','llamacpp','http://localhost:8080/v1','old-key',1,1)").run(connectionId);
    database.prepare("INSERT INTO ai_models (connection_id,model_id,label,context_tokens,max_output_tokens,updated_at) VALUES (?,'manual','Manual model',4096,512,1)").run(connectionId);
    database.prepare("INSERT INTO stories (id,title,connection_id,model_id,created_at,updated_at) VALUES ('story','Existing story',?,'manual',1,1)").run(connectionId);
    database.prepare("INSERT INTO presets (id,name,connection_id,model_id,settings_json,created_at,updated_at) VALUES ('custom','Existing preset',?,'manual',?,1,1)").run(connectionId, JSON.stringify({ temperature: 0.8 }));
    const settings = JSON.stringify({ defaultModel: { connectionId, modelId: "manual" }, interface: { uiFontSize: 17 }, ai: { streamResponses: false } });
    database.prepare("UPDATE app_settings SET settings_json=?,revision=7 WHERE id='default'").run(settings);
    const storyBefore = database.prepare("SELECT * FROM stories WHERE id='story'").get();
    const presetBefore = database.prepare("SELECT * FROM presets WHERE id='custom'").get();
    const settingsBefore = database.prepare("SELECT * FROM app_settings").get();

    vi.stubEnv("TEXTSTUDIO_AI_PROVIDER", "local");
    vi.stubEnv("TEXTSTUDIO_AI_BASE_URL", "localhost:8080");
    vi.stubEnv("TEXTSTUDIO_AI_API_KEY", "new-key");
    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", '["first"]');
    migrateDatabase(database);
    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", '["first",{"id":"second","contextTokens":32768,"maxOutputTokens":2048}]');
    migrateDatabase(database);

    expect(database.prepare("SELECT id,api_key FROM ai_connections").all()).toEqual([{ id: connectionId, api_key: "new-key" }]);
    expect(database.prepare("SELECT model_id FROM ai_models WHERE connection_id=? ORDER BY model_id").all(connectionId)).toEqual([
      { model_id: "first" },
      { model_id: "manual" },
      { model_id: "second" },
    ]);
    expect(database.prepare("SELECT * FROM stories WHERE id='story'").get()).toEqual(storyBefore);
    expect(database.prepare("SELECT * FROM presets WHERE id='custom'").get()).toEqual(presetBefore);
    expect(database.prepare("SELECT * FROM app_settings").get()).toEqual(settingsBefore);

    database.prepare("UPDATE ai_connections SET enabled=0,name='Renamed',revision=8 WHERE id=?").run(connectionId);
    database.prepare("UPDATE ai_models SET label='UI label',enabled=0 WHERE model_id='first'").run();
    migrateDatabase(database);
    expect(database.prepare("SELECT name,enabled,revision FROM ai_connections WHERE id=?").get(connectionId)).toEqual({ name: "Renamed", enabled: 0, revision: 8 });
    expect(database.prepare("SELECT label,enabled FROM ai_models WHERE model_id='first'").get()).toEqual({ label: "UI label", enabled: 0 });
    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", '["second"]');
    migrateDatabase(database);
    expect(database.prepare("SELECT label,enabled FROM ai_models WHERE model_id='first'").get()).toEqual({ label: "UI label", enabled: 0 });
  });

  it("disables models and providers removed from .env, and restores them when re-added", () => {
    const enabled = () => database.prepare("SELECT c.kind,c.enabled AS connection,m.model_id,m.enabled FROM ai_connections c JOIN ai_models m ON m.connection_id=c.id ORDER BY c.kind,m.model_id").all();
    vi.stubEnv("TEXTSTUDIO_AI_PROVIDER", "nanogpt");
    vi.stubEnv("TEXTSTUDIO_NANOGPT_MODELS_JSON", '["nano"]');
    migrateDatabase(database);
    const nano = database.prepare("SELECT id FROM ai_connections WHERE kind='nanogpt'").get() as { id: string };
    database.prepare("INSERT INTO ai_models (connection_id,model_id,label,context_tokens,max_output_tokens,updated_at) VALUES (?,'manual','Manual model',4096,512,1)").run(nano.id);

    vi.stubEnv("TEXTSTUDIO_AI_PROVIDER", "local");
    vi.stubEnv("TEXTSTUDIO_NANOGPT_MODELS_JSON", "");
    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", '["old","kept"]');
    migrateDatabase(database);
    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", '["kept","new"]');
    migrateDatabase(database);
    expect(enabled()).toEqual([
      { kind: "llamacpp", connection: 1, model_id: "kept", enabled: 1 },
      { kind: "llamacpp", connection: 1, model_id: "new", enabled: 1 },
      { kind: "llamacpp", connection: 1, model_id: "old", enabled: 0 },
      { kind: "nanogpt", connection: 0, model_id: "manual", enabled: 1 },
      { kind: "nanogpt", connection: 0, model_id: "nano", enabled: 1 },
    ]);

    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", '["kept","new","old"]');
    vi.stubEnv("TEXTSTUDIO_NANOGPT_MODELS_JSON", '["nano"]');
    migrateDatabase(database);
    expect(enabled()).toEqual([
      { kind: "llamacpp", connection: 1, model_id: "kept", enabled: 1 },
      { kind: "llamacpp", connection: 1, model_id: "new", enabled: 1 },
      { kind: "llamacpp", connection: 1, model_id: "old", enabled: 1 },
      { kind: "nanogpt", connection: 1, model_id: "manual", enabled: 1 },
      { kind: "nanogpt", connection: 1, model_id: "nano", enabled: 1 },
    ]);
  });

  it("prunes catalogs synced before model ownership was tracked", () => {
    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", '["stale"]');
    migrateDatabase(database);
    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", '["current"]');
    migrateDatabase(database);
    // Recreate an older database: the stale model was left enabled and ownership was never recorded.
    database.prepare("UPDATE ai_models SET enabled=1").run();
    database.prepare("UPDATE ai_environment_connections SET model_ids_json=NULL").run();
    migrateDatabase(database);
    expect(database.prepare("SELECT model_id,enabled FROM ai_models ORDER BY model_id").all()).toEqual([
      { model_id: "current", enabled: 1 },
      { model_id: "stale", enabled: 0 },
    ]);
  });

  it("keeps identically named models separate when changing providers", () => {
    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", '["vendor/shared","vendor/alternative"]');
    vi.stubEnv("TEXTSTUDIO_AI_API_KEY", "generic-key");
    for (const provider of ["local", "nanogpt", "openrouter"]) {
      vi.stubEnv("TEXTSTUDIO_AI_PROVIDER", provider);
      migrateDatabase(database);
    }
    expect(database.prepare("SELECT c.kind,m.model_id FROM ai_connections c JOIN ai_models m ON m.connection_id=c.id ORDER BY c.kind,m.model_id").all()).toEqual([
      { kind: "llamacpp", model_id: "vendor/alternative" },
      { kind: "llamacpp", model_id: "vendor/shared" },
      { kind: "nanogpt", model_id: "vendor/alternative" },
      { kind: "nanogpt", model_id: "vendor/shared" },
      { kind: "openrouter", model_id: "vendor/alternative" },
      { kind: "openrouter", model_id: "vendor/shared" },
    ]);
  });

  it("allows useful cloud output limits while retaining explicit model caps", async () => {
    vi.stubEnv("TEXTSTUDIO_AI_PROVIDER", "nanogpt");
    vi.stubEnv("TEXTSTUDIO_NANOGPT_MODELS_JSON", '["reasoning-model",{"id":"label-only","label":"Named model"},{"id":"limited","maxOutputTokens":128}]');
    migrateDatabase(database);
    vi.stubGlobal("textStudioDb", database);
    // Install the isolated database before importing the provider, which loads db/client.
    const { compileRequest, resolveModel } = await import("@/lib/ai/provider");
    const connection = database.prepare("SELECT id FROM ai_connections WHERE kind='nanogpt'").get() as { id: string };
    const compile = (modelId: string) => compileRequest({
      kind: "generation", model: resolveModel({ connectionId: connection.id, modelId }).model,
      messages: [{ role: "user", content: "Continue the story." }], settings: { outputLimit: 1024 },
    }).body;
    expect(compile("reasoning-model").max_tokens).toBe(1024);
    expect(compile("label-only").max_tokens).toBe(1024);
    expect(compile("limited").max_tokens).toBe(128);
  });

  it("retains legacy catalogs, capability ranges, estimated tokenizers, and NanoGPT subscription URLs", () => {
    vi.stubEnv("TEXTSTUDIO_AI_BASE_URL", "localhost:8080");
    vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", JSON.stringify([{ id: "local-model", tokenizer: "cl100k_base", estimatedTokenCounts: true, capabilities: { topK: { min: 0, max: 100, step: 1 }, stop: true, logprobs: false } }]));
    vi.stubEnv("TEXTSTUDIO_OPENROUTER_API_KEY", "router-key");
    vi.stubEnv("TEXTSTUDIO_OPENROUTER_MODELS_JSON", '["openrouter/vendor/router"]');
    vi.stubEnv("TEXTSTUDIO_NANOGPT_API_KEY", "nano-key");
    vi.stubEnv("TEXTSTUDIO_NANOGPT_BASE_URL", "https://nano-gpt.com/api/subscription/v1");
    vi.stubEnv("TEXTSTUDIO_NANOGPT_MODELS_JSON", '["vendor/nano"]');
    migrateDatabase(database);
    const local = database.prepare("SELECT profile_json FROM ai_models WHERE model_id='local-model'").get() as { profile_json: string };
    expect(modelProfileSchema.parse(JSON.parse(local.profile_json))).toMatchObject({
      tokenizerId: "cl100k_base", estimatedTokenCounts: true,
      capabilities: { topK: { state: "supported", evidence: "user", min: 0, max: 100, step: 1 }, stop: { state: "supported" }, logprobs: { state: "unsupported" } },
    });
    expect(database.prepare("SELECT base_url,api_key FROM ai_connections WHERE kind='nanogpt'").get()).toEqual({ base_url: "https://nano-gpt.com/api/subscription/v1", api_key: "nano-key" });
    expect(database.prepare("SELECT model_id FROM ai_models WHERE model_id='vendor/router'").get()).toEqual({ model_id: "vendor/router" });
  });

  it.each([
    ["TEXTSTUDIO_AI_PROVIDER", "unsupported"],
    ["TEXTSTUDIO_AI_MODELS_JSON", "not-json"],
    ["TEXTSTUDIO_AI_MODELS_JSON", '[{"id":"invalid","contextTokens":0}]'],
    ["TEXTSTUDIO_NANOGPT_MODELS_JSON", '[""]'],
  ])("rejects invalid %s without partially applying configuration", (key, value) => {
    vi.stubEnv("TEXTSTUDIO_AI_BASE_URL", "localhost:8080");
    vi.stubEnv(key, value);
    expect(() => migrateDatabase(database)).toThrow(key);
    expect(database.prepare("SELECT * FROM ai_connections").all()).toEqual([]);
    expect(database.pragma("user_version", { simple: true })).toBe(6);
  });
});
