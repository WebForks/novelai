import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { appSettingsSchema, type BackendKind } from "@/domain/ai";
import { syncEnvironmentConnections, type EnvironmentConnectionIds } from "./environment-ai";

const CURRENT_VERSION = 6;
const schema = `
CREATE TABLE IF NOT EXISTS shelves (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ai_connections (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, base_url TEXT NOT NULL, api_key TEXT, enabled INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ai_models (connection_id TEXT NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE, model_id TEXT NOT NULL, label TEXT NOT NULL, context_tokens INTEGER NOT NULL, max_output_tokens INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, profile_json TEXT NOT NULL DEFAULT '{}', discovered_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL, PRIMARY KEY(connection_id,model_id));
CREATE TABLE IF NOT EXISTS ai_environment_connections (provider TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS app_settings (id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, settings_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS stories (id TEXT PRIMARY KEY, shelf_id TEXT REFERENCES shelves(id) ON DELETE SET NULL, title TEXT NOT NULL, preview TEXT NOT NULL DEFAULT '', favorite INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT 'storyteller', has_generated INTEGER NOT NULL DEFAULT 0, current_node_id TEXT, initial_node_id TEXT, revision INTEGER NOT NULL DEFAULT 0, genre TEXT NOT NULL DEFAULT '', tags_json TEXT NOT NULL DEFAULT '[]', memory TEXT NOT NULL DEFAULT '', authors_note TEXT NOT NULL DEFAULT '', ephemeral_context TEXT NOT NULL DEFAULT '', system_prompt TEXT NOT NULL DEFAULT '', prefill TEXT NOT NULL DEFAULT '', connection_id TEXT REFERENCES ai_connections(id) ON DELETE RESTRICT, model_id TEXT NOT NULL DEFAULT 'demo', preset_id TEXT, generation_settings_json TEXT NOT NULL DEFAULT '{}', context_settings_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS history_nodes (id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, parent_id TEXT REFERENCES history_nodes(id) ON DELETE CASCADE, selected_child_id TEXT, kind TEXT NOT NULL, steps_json TEXT NOT NULL, checkpoint_json TEXT, sealed INTEGER NOT NULL DEFAULT 0, request_id TEXT UNIQUE, generation_metadata_json TEXT, context_snapshot_json TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS presets (id TEXT PRIMARY KEY, name TEXT NOT NULL, connection_id TEXT REFERENCES ai_connections(id) ON DELETE RESTRICT, model_id TEXT NOT NULL, settings_json TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, built_in INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lorebook_categories (id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, name TEXT NOT NULL, position INTEGER NOT NULL, collapsed INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, entry_header TEXT NOT NULL DEFAULT '', use_category_defaults INTEGER NOT NULL DEFAULT 0, create_subcontext INTEGER NOT NULL DEFAULT 0, default_placement_json TEXT NOT NULL DEFAULT '{}', subcontext_placement_json TEXT, phrase_bias_groups_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lorebook_entries (id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, category_id TEXT REFERENCES lorebook_categories(id) ON DELETE SET NULL, name TEXT NOT NULL, position INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, hidden INTEGER NOT NULL DEFAULT 0, always_on INTEGER NOT NULL DEFAULT 0, cascade_activation INTEGER NOT NULL DEFAULT 0, key_relative INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '', keys_json TEXT NOT NULL DEFAULT '[]', search_range INTEGER NOT NULL DEFAULT 1000, placement_json TEXT NOT NULL DEFAULT '{}', conditions_json TEXT NOT NULL DEFAULT '[]', phrase_bias_groups_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS paragraph_summaries (story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, paragraph_hash TEXT NOT NULL, summary TEXT NOT NULL, size_percent INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY(story_id,paragraph_hash));
CREATE TABLE IF NOT EXISTS summary_state (story_id TEXT PRIMARY KEY REFERENCES stories(id) ON DELETE CASCADE, entry_id TEXT NOT NULL, rendered_text TEXT NOT NULL DEFAULT '', hashes_json TEXT NOT NULL DEFAULT '[]', mode TEXT NOT NULL DEFAULT 'sync', updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lorebook_entry_images (entry_id TEXT PRIMARY KEY REFERENCES lorebook_entries(id) ON DELETE CASCADE, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, mime TEXT NOT NULL, data BLOB NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
-- The side chat: questions the reader asked about a story, each with its answer. Kept apart from the story and its revision.
CREATE TABLE IF NOT EXISTS story_chat_turns (id TEXT PRIMARY KEY, story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE, question TEXT NOT NULL, answer TEXT NOT NULL, finish_reason TEXT NOT NULL DEFAULT 'stop', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS story_chat_idx ON story_chat_turns(story_id, created_at);
CREATE INDEX IF NOT EXISTS history_story_idx ON history_nodes(story_id, created_at);
CREATE INDEX IF NOT EXISTS story_shelf_idx ON stories(shelf_id, updated_at);
`;

type Column = { name: string };
const columns = (db: Database.Database, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Column[]).map(({ name }) => name);
const addColumn = (db: Database.Database, table: string, name: string, declaration: string) => { if (!columns(db, table).includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${declaration}`); };


function migrateConnections(db: Database.Database, connectionIds: EnvironmentConnectionIds): void {
  const now = Date.now();
  const localId = connectionIds.get("local") ?? null;
  const openRouterId = connectionIds.get("openrouter") ?? null;
  const storyRows = db.prepare("SELECT id,model_id FROM stories WHERE connection_id IS NULL AND model_id <> 'demo'").all() as Array<{id:string;model_id:string}>;
  const presetRows = db.prepare("SELECT id,model_id FROM presets WHERE connection_id IS NULL AND model_id <> 'demo'").all() as Array<{id:string;model_id:string}>;
  const ensureUnavailable = (modelId: string, preferredId: string | null, kind: BackendKind) => {
    let connectionId = preferredId;
    if (!connectionId) {
      const row = db.prepare("SELECT id FROM ai_connections WHERE kind=? AND enabled=0 ORDER BY created_at LIMIT 1").get(kind) as {id:string}|undefined;
      connectionId = row?.id || randomUUID();
      if (!row) db.prepare("INSERT INTO ai_connections (id,name,kind,base_url,enabled,revision,created_at,updated_at) VALUES (?,?,?,?,0,0,?,?)").run(connectionId, `${kind} (unavailable)`, kind, kind === "openrouter" ? "https://openrouter.ai/api/v1" : "http://127.0.0.1:8080/v1", now, now);
    }
    db.prepare("INSERT OR IGNORE INTO ai_models (connection_id,model_id,label,context_tokens,max_output_tokens,enabled,profile_json,discovered_json,updated_at) VALUES (?,?,?,?,?,0,'{}','{}',?)").run(connectionId, modelId, modelId, 8192, 256, now);
    return connectionId;
  };
  for (const row of [...storyRows.map((item) => ({...item,table:"stories"})), ...presetRows.map((item) => ({...item,table:"presets"}))]) {
    const routed = row.model_id.startsWith("openrouter/");
    const modelId = routed ? row.model_id.slice("openrouter/".length) : row.model_id;
    const connectionId = ensureUnavailable(modelId, routed ? openRouterId : localId, routed ? "openrouter" : "llamacpp");
    db.prepare(`UPDATE ${row.table} SET connection_id=?,model_id=? WHERE id=?`).run(connectionId, modelId, row.id);
  }
  db.prepare("INSERT OR IGNORE INTO app_settings (id,revision,settings_json,updated_at) VALUES ('default',0,?,?)").run(JSON.stringify(appSettingsSchema.parse({})), now);
}

const optionalPresetSettingKeys = [
  "outputLimit", "temperature", "topP", "topK", "minP", "presencePenalty",
  "frequencyPenalty", "repetitionPenalty", "seed", "stop", "minTokens",
  "logprobs", "topLogprobs", "logitBias", "backendOptions",
] as const;

function repairPresetSettings(db: Database.Database): void {
  const rows = db.prepare("SELECT id,settings_json FROM presets").all() as Array<{ id: string; settings_json: string }>;
  const update = db.prepare("UPDATE presets SET settings_json=? WHERE id=?");
  for (const row of rows) {
    let value: unknown;
    try {
      value = JSON.parse(row.settings_json);
    } catch {
      throw new Error(`Invalid preset settings JSON for preset ${row.id}`);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const settings = value as Record<string, unknown>;
    let changed = false;
    for (const key of optionalPresetSettingKeys) {
      if (settings[key] === null) {
        delete settings[key];
        changed = true;
      }
    }
    if (changed) update.run(JSON.stringify(settings), row.id);
  }
}

function migrateLegacyDensityDefaults(db: Database.Database): void {
  const row = db.prepare("SELECT settings_json FROM app_settings WHERE id='default'").get() as { settings_json: string } | undefined;
  if (!row) return;
  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(row.settings_json) as Record<string, unknown>;
  } catch {
    return;
  }
  if (!settings.interface || typeof settings.interface !== "object" || Array.isArray(settings.interface)) return;
  const preferences = settings.interface as Record<string, unknown>;
  let changed = false;
  if (preferences.uiFontSize === 16) {
    preferences.uiFontSize = 14;
    changed = true;
  }
  if (preferences.editorFontSize === 18) {
    preferences.editorFontSize = 16;
    changed = true;
  }
  if (changed) db.prepare("UPDATE app_settings SET settings_json=? WHERE id='default'").run(JSON.stringify(settings));
}

// Imports before version 5 read NovelAI's default tokenBudget of 1 (the whole context) as a single token, which starved every entry.
function repairOneTokenLoreBudgets(db: Database.Database): void {
  const oneToken = (column: string) => `json_extract(${column},'$.tokenBudget.unit')='tokens' AND json_extract(${column},'$.tokenBudget.value')=1`;
  for (const [table, column] of [["lorebook_entries", "placement_json"], ["lorebook_categories", "default_placement_json"], ["lorebook_categories", "subcontext_placement_json"]] as const) {
    db.exec(`UPDATE ${table} SET ${column}=json_set(${column},'$.tokenBudget.unit','fraction') WHERE json_valid(${column}) AND ${oneToken(column)}`);
  }
}

function normalizeInlineGenerationNodes(db: Database.Database): void {
  db.prepare("UPDATE history_nodes SET kind='generation' WHERE kind='inline-generation'").run();
}

function removeFimModelProfiles(db: Database.Database): void {
  db.prepare("UPDATE ai_models SET profile_json=json_remove(profile_json,'$.fim') WHERE json_valid(profile_json) AND json_type(profile_json,'$.fim') IS NOT NULL").run();
}

export function migrateDatabase(db: Database.Database): void {
  db.transaction(() => {
    const previousVersion = Number(db.pragma("user_version", { simple: true })) || 0;
    db.exec(schema);
    addColumn(db, "lorebook_categories", "enabled", "INTEGER NOT NULL DEFAULT 1");
    addColumn(db, "lorebook_categories", "use_category_defaults", "INTEGER NOT NULL DEFAULT 0");
    addColumn(db, "lorebook_categories", "create_subcontext", "INTEGER NOT NULL DEFAULT 0");
    addColumn(db, "lorebook_entries", "cascade_activation", "INTEGER NOT NULL DEFAULT 0");
    addColumn(db, "lorebook_entries", "key_relative", "INTEGER NOT NULL DEFAULT 0");
    addColumn(db, "lorebook_entries", "context_order", "INTEGER");
    addColumn(db, "ai_models", "preferences_json", "TEXT NOT NULL DEFAULT '{}'");
    addColumn(db, "ai_environment_connections", "model_ids_json", "TEXT");
    addColumn(db, "stories", "connection_id", "TEXT REFERENCES ai_connections(id) ON DELETE RESTRICT");
    db.exec("CREATE INDEX IF NOT EXISTS story_connection_idx ON stories(connection_id)");
    addColumn(db, "presets", "connection_id", "TEXT REFERENCES ai_connections(id) ON DELETE RESTRICT");
    addColumn(db, "presets", "revision", "INTEGER NOT NULL DEFAULT 0");
    const now = Date.now();
    db.prepare("INSERT OR IGNORE INTO presets (id,name,connection_id,model_id,settings_json,revision,built_in,created_at,updated_at) VALUES (?,?,?,?,?,0,1,?,?)").run("balanced", "Balanced", null, "demo", JSON.stringify({ temperature: 1, outputLimit: 256, topP: .95, topK: 40, stop: [] }), now, now);
    const connectionIds = syncEnvironmentConnections(db);
    if (previousVersion < 2) migrateConnections(db, connectionIds);
    if (previousVersion < 3) repairPresetSettings(db);
    if (previousVersion < 4) migrateLegacyDensityDefaults(db);
    if (previousVersion < 5) repairOneTokenLoreBudgets(db);
    if (previousVersion < 6) { normalizeInlineGenerationNodes(db); removeFimModelProfiles(db); }
    db.pragma(`user_version = ${CURRENT_VERSION}`);
  }).immediate();
}
