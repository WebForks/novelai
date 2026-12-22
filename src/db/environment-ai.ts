import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";
import { capabilityEvidenceSchema, capabilityStateSchema, normalizeConnectionBaseUrl, type BackendKind } from "@/domain/ai";

const providerSchema = z.enum(["local", "nanogpt", "openrouter", "refuseless"]);
type EnvironmentProvider = z.infer<typeof providerSchema>;
export type EnvironmentConnectionIds = Map<EnvironmentProvider, string>;
const capabilitySchema = z.object({
  state: capabilityStateSchema.default("supported"),
  evidence: capabilityEvidenceSchema.default("user"),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  step: z.number().finite().positive().optional(),
});
const modelSchema = z.object({
  id: z.string().trim().min(1).max(240),
  label: z.string().trim().min(1).max(240).optional(),
  contextTokens: z.number().int().positive().default(8192),
  maxOutputTokens: z.number().int().positive().optional(),
  tokenizer: z.string().trim().min(1).max(120).optional(),
  estimatedTokenCounts: z.boolean().optional(),
  capabilities: z.record(z.union([z.boolean(), capabilitySchema])).default({}),
});
type EnvironmentModel = z.infer<typeof modelSchema> & { maxOutputTokens: number };
type EnvironmentConnection = {
  provider: EnvironmentProvider;
  kind: BackendKind;
  name: string;
  baseUrl: string;
  apiKey: string | null;
  models: EnvironmentModel[];
};

function catalog(raw: string | undefined, variable: string, provider: EnvironmentProvider): EnvironmentModel[] {
  if (!raw?.trim()) return [];
  try {
    const values = z.array(z.union([z.string(), modelSchema])).parse(JSON.parse(raw));
    return values.map((value) => {
      const model = typeof value === "string" ? modelSchema.parse({ id: value }) : value;
      return { ...model, maxOutputTokens: model.maxOutputTokens ?? (provider === "local" ? 256 : 4096) };
    });
  } catch {
    throw new Error(`${variable} must be a JSON array of model IDs or objects with an id and positive token limits`);
  }
}

function environmentConnections(env: NodeJS.ProcessEnv): EnvironmentConnection[] {
  const selected = providerSchema.safeParse(env.TEXTSTUDIO_AI_PROVIDER?.trim() || "local");
  if (!selected.success) throw new Error("TEXTSTUDIO_AI_PROVIDER must be local, nanogpt, openrouter, or refuseless");
  const genericModels = catalog(env.TEXTSTUDIO_AI_MODELS_JSON, "TEXTSTUDIO_AI_MODELS_JSON", selected.data);
  const connections: EnvironmentConnection[] = [];
  for (const provider of providerSchema.options) {
    const isSelected = provider === selected.data;
    const prefix = `TEXTSTUDIO_${provider.toUpperCase()}`;
    const specificModels = provider === "local" ? [] : catalog(
      env[`${prefix}_MODELS_JSON`],
      `${prefix}_MODELS_JSON`,
      provider,
    );
    const models = new Map<string, EnvironmentModel>();
    for (const model of [...specificModels, ...(isSelected ? genericModels : [])]) {
      const id = provider === "openrouter" ? model.id.replace(/^openrouter\//, "") : model.id;
      if (!id) throw new Error("OpenRouter model IDs must include a model name");
      models.set(id, { ...model, id });
    }
    const specificKey = provider === "local" ? undefined : env[`${prefix}_API_KEY`];
    const apiKey = (isSelected ? env.TEXTSTUDIO_AI_API_KEY?.trim() : undefined) || specificKey?.trim() || null;
    const configuredUrl = provider === "local" ? (isSelected ? env.TEXTSTUDIO_AI_BASE_URL?.trim() : undefined) : env[`${prefix}_BASE_URL`]?.trim();
    if (!configuredUrl && !apiKey && !models.size && !(isSelected && env.TEXTSTUDIO_AI_PROVIDER?.trim())) continue;
    const kind: BackendKind = provider === "local" ? "llamacpp" : provider;
    const defaults = {
      local: { name: "llama.cpp", url: "http://127.0.0.1:8080/v1" },
      nanogpt: { name: "NanoGPT", url: "https://api.nano-gpt.com/api/v1" },
      openrouter: { name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
      refuseless: { name: "Refuseless", url: "https://api.refuseless.com/v1" },
    }[provider];
    const baseUrl = normalizeConnectionBaseUrl(kind, configuredUrl || defaults.url);
    connections.push({ provider, kind, name: defaults.name, baseUrl, apiKey, models: [...models.values()] });
  }
  return connections;
}

// First model listed for TEXTSTUDIO_AI_PROVIDER; new stories use it when no
// default model has been chosen in settings.
export function environmentDefaultModel(db: Database.Database, env: NodeJS.ProcessEnv = process.env): { connectionId: string; modelId: string } | null {
  let connections: EnvironmentConnection[];
  try { connections = environmentConnections(env); } catch { return null; }
  const selected = env.TEXTSTUDIO_AI_PROVIDER?.trim() || "local";
  const config = connections.find((item) => item.provider === selected);
  if (!config?.models.length) return null;
  const managed = db.prepare("SELECT e.connection_id AS id FROM ai_environment_connections e JOIN ai_connections c ON c.id=e.connection_id WHERE e.provider=? AND c.enabled=1").get(config.provider) as { id: string } | undefined;
  if (!managed) return null;
  const enabled = new Set((db.prepare("SELECT model_id FROM ai_models WHERE connection_id=? AND enabled=1").all(managed.id) as { model_id: string }[]).map((row) => row.model_id));
  const model = config.models.find((item) => enabled.has(item.id));
  return model ? { connectionId: managed.id, modelId: model.id } : null;
}

// Called inside the startup migration transaction. Unchanged .env values do not
// overwrite UI edits. When .env changes, models it stopped listing and providers
// it dropped are disabled (never deleted), so story references stay intact.
export function syncEnvironmentConnections(db: Database.Database, env: NodeJS.ProcessEnv = process.env): EnvironmentConnectionIds {
  const ids: EnvironmentConnectionIds = new Map();
  const configs = environmentConnections(env);
  const configured = new Set(configs.map((config) => config.provider));
  for (const row of db.prepare("SELECT provider,connection_id,fingerprint FROM ai_environment_connections").all() as { provider: EnvironmentProvider; connection_id: string; fingerprint: string }[]) {
    if (configured.has(row.provider) || !row.fingerprint) continue;
    // An empty fingerprint marks the provider as removed, so re-adding it re-enables the connection.
    db.prepare("UPDATE ai_connections SET enabled=0,revision=revision+1,updated_at=? WHERE id=?").run(Date.now(), row.connection_id);
    db.prepare("UPDATE ai_environment_connections SET fingerprint='' WHERE provider=?").run(row.provider);
  }
  for (const config of configs) {
    const fingerprint = createHash("sha256").update(JSON.stringify(config)).digest("hex");
    const managed = db.prepare("SELECT connection_id,fingerprint,model_ids_json FROM ai_environment_connections WHERE provider=?").get(config.provider) as { connection_id: string; fingerprint: string; model_ids_json: string | null } | undefined;
    const legacy = !managed ? db.prepare("SELECT id FROM ai_connections WHERE kind=? AND name=? AND base_url=? ORDER BY created_at,id LIMIT 1").get(config.kind, config.name, config.baseUrl) as { id: string } | undefined : undefined;
    const id = managed?.connection_id || legacy?.id || randomUUID();
    ids.set(config.provider, id);
    if (managed?.fingerprint === fingerprint && managed.model_ids_json !== null) continue;
    const now = Date.now();
    if (!managed && !legacy) {
      db.prepare("INSERT INTO ai_connections (id,name,kind,base_url,api_key,enabled,revision,created_at,updated_at) VALUES (?,?,?,?,?,1,0,?,?)").run(id, config.name, config.kind, config.baseUrl, config.apiKey, now, now);
    } else {
      db.prepare("UPDATE ai_connections SET kind=?,base_url=?,api_key=?,enabled=CASE WHEN ? THEN 1 ELSE enabled END,revision=revision+1,updated_at=? WHERE id=?").run(config.kind, config.baseUrl, config.apiKey, Number(managed?.fingerprint === ""), now, id);
    }
    // Models this .env previously listed. Catalogs synced before ownership was
    // tracked count every model on the connection as environment-owned.
    const previous = new Set<string>(!managed ? [] : managed.model_ids_json !== null ? JSON.parse(managed.model_ids_json) as string[] : (db.prepare("SELECT model_id FROM ai_models WHERE connection_id=?").all(id) as { model_id: string }[]).map((row) => row.model_id));
    const listed = new Set(config.models.map((model) => model.id));
    const insert = db.prepare("INSERT INTO ai_models (connection_id,model_id,label,context_tokens,max_output_tokens,enabled,profile_json,discovered_json,updated_at) VALUES (?,?,?,?,?,1,?,'{}',?) ON CONFLICT(connection_id,model_id) DO UPDATE SET label=excluded.label,context_tokens=excluded.context_tokens,max_output_tokens=excluded.max_output_tokens,profile_json=excluded.profile_json,updated_at=excluded.updated_at");
    const setEnabled = db.prepare("UPDATE ai_models SET enabled=?,updated_at=? WHERE connection_id=? AND model_id=?");
    for (const model of config.models) {
      const capabilities = Object.fromEntries(Object.entries(model.capabilities).map(([key, value]) => [key, typeof value === "boolean" ? { state: value ? "supported" : "unsupported", evidence: "user" } : value]));
      const profile = { tokenizerId: model.tokenizer, estimatedTokenCounts: model.estimatedTokenCounts, capabilities };
      insert.run(id, model.id, model.label || model.id, model.contextTokens, model.maxOutputTokens, JSON.stringify(profile), now);
      if (!previous.has(model.id)) setEnabled.run(1, now, id, model.id);
    }
    for (const modelId of previous) if (!listed.has(modelId)) setEnabled.run(0, now, id, modelId);
    db.prepare("INSERT INTO ai_environment_connections (provider,connection_id,fingerprint,model_ids_json) VALUES (?,?,?,?) ON CONFLICT(provider) DO UPDATE SET connection_id=excluded.connection_id,fingerprint=excluded.fingerprint,model_ids_json=excluded.model_ids_json").run(config.provider, id, fingerprint, JSON.stringify([...listed]));
  }
  return ids;
}
