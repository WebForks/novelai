import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrateDatabase } from "@/db/schema-migrations";

describe("database startup migration", () => {
  let directory = "";

  afterEach(() => {
    delete (globalThis as { textStudioDb?: Database.Database }).textStudioDb;
    delete process.env.DATABASE_URL;
    vi.resetModules();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("upgrades a pre-cascade Lorebook table before repository access", async () => {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-legacy-"));
    const databasePath = path.join(directory, "legacy.sqlite");
    const legacy = new Database(databasePath);
    legacy.exec(`
      CREATE TABLE lorebook_entries (
        id TEXT PRIMARY KEY,
        story_id TEXT NOT NULL,
        category_id TEXT,
        name TEXT NOT NULL,
        position INTEGER NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        hidden INTEGER NOT NULL DEFAULT 0,
        always_on INTEGER NOT NULL DEFAULT 0,
        text TEXT NOT NULL DEFAULT '',
        keys_json TEXT NOT NULL DEFAULT '[]',
        search_range INTEGER NOT NULL DEFAULT 1000,
        placement_json TEXT NOT NULL DEFAULT '{}',
        conditions_json TEXT NOT NULL DEFAULT '[]',
        phrase_bias_groups_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    legacy.close();

    process.env.DATABASE_URL = `file:${databasePath}`;
    const { db } = await import("@/db/client");
    const columns = (db.prepare("PRAGMA table_info(lorebook_entries)").all() as { name: string }[]).map((column) => column.name);

    expect(columns).toContain("cascade_activation");
    db.close();
  });

  it("removes only null optional preset settings without touching story history", () => {
    const database = new Database(":memory:");
    migrateDatabase(database);
    database.exec("PRAGMA user_version = 2");
    database.prepare("UPDATE presets SET settings_json=?,revision=7,updated_at=123 WHERE id='balanced'")
      .run(JSON.stringify({ temperature: 0.8, minP: null, stop: null, custom: null }));
    database.prepare("INSERT INTO stories (id,title,current_node_id,initial_node_id,model_id,created_at,updated_at) VALUES ('story','Parity audit','root','root','demo',10,11)").run();
    database.prepare("INSERT INTO history_nodes (id,story_id,kind,steps_json,checkpoint_json,sealed,created_at) VALUES ('root','story','root','[]','{\"type\":\"doc\",\"content\":[]}',1,10)").run();
    const storyBefore = database.prepare("SELECT * FROM stories WHERE id='story'").get();
    const historyBefore = database.prepare("SELECT * FROM history_nodes WHERE id='root'").get();

    migrateDatabase(database);

    const preset = database.prepare("SELECT settings_json,revision,updated_at FROM presets WHERE id='balanced'").get() as { settings_json: string; revision: number; updated_at: number };
    expect(JSON.parse(preset.settings_json)).toEqual({ temperature: 0.8, custom: null });
    expect(preset.revision).toBe(7);
    expect(preset.updated_at).toBe(123);
    expect(database.prepare("SELECT * FROM stories WHERE id='story'").get()).toEqual(storyBefore);
    expect(database.prepare("SELECT * FROM history_nodes WHERE id='root'").get()).toEqual(historyBefore);

    const repaired = preset.settings_json;
    migrateDatabase(database);
    expect((database.prepare("SELECT settings_json FROM presets WHERE id='balanced'").get() as { settings_json: string }).settings_json).toBe(repaired);
    database.close();
  });

  it("migrates only the former interface density defaults", () => {
    const database = new Database(":memory:");
    migrateDatabase(database);
    const row = database.prepare("SELECT settings_json,revision,updated_at FROM app_settings WHERE id='default'").get() as { settings_json: string; revision: number; updated_at: number };
    const settings = JSON.parse(row.settings_json);
    settings.interface.uiFontSize = 16;
    settings.interface.editorFontSize = 18;
    settings.interface.maxLineWidth = 777;
    database.prepare("UPDATE app_settings SET settings_json=?,revision=9,updated_at=123 WHERE id='default'").run(JSON.stringify(settings));
    database.exec("PRAGMA user_version = 3");

    migrateDatabase(database);

    const migrated = database.prepare("SELECT settings_json,revision,updated_at FROM app_settings WHERE id='default'").get() as { settings_json: string; revision: number; updated_at: number };
    expect(JSON.parse(migrated.settings_json).interface).toMatchObject({ uiFontSize: 14, editorFontSize: 16, maxLineWidth: 777 });
    expect(migrated.revision).toBe(9);
    expect(migrated.updated_at).toBe(123);
    database.close();
  });

  it("preserves non-null values and identifies invalid preset JSON", () => {
    const database = new Database(":memory:");
    migrateDatabase(database);
    database.exec("PRAGMA user_version = 2");
    database.prepare("UPDATE presets SET settings_json=? WHERE id='balanced'").run(JSON.stringify({ minP: "invalid" }));
    migrateDatabase(database);
    expect(JSON.parse((database.prepare("SELECT settings_json FROM presets WHERE id='balanced'").get() as { settings_json: string }).settings_json)).toEqual({ minP: "invalid" });

    database.exec("PRAGMA user_version = 2");
    database.prepare("UPDATE presets SET settings_json='not-json' WHERE id='balanced'").run();
    expect(() => migrateDatabase(database)).toThrow("Invalid preset settings JSON for preset balanced");
    expect(database.pragma("user_version", { simple: true })).toBe(2);
    database.close();
  });

  it("repairs lore budgets that an earlier import stored as one token", () => {
    const database = new Database(":memory:");
    migrateDatabase(database);
    const oneToken = JSON.stringify({ prefix: "", suffix: "\n", tokenBudget: { unit: "tokens", value: 1 }, reservedTokens: { unit: "tokens", value: 0 } }), twoTokens = oneToken.replace('"value":1', '"value":2');
    database.exec(`INSERT INTO stories (id,title,created_at,updated_at) VALUES ('s','Story',0,0);
      INSERT INTO lorebook_categories (id,story_id,name,position,default_placement_json,subcontext_placement_json,created_at,updated_at) VALUES ('c','s','People',0,'${oneToken}','${oneToken}',0,0);
      INSERT INTO lorebook_entries (id,story_id,name,position,placement_json,created_at,updated_at) VALUES ('a','s','John',0,'${oneToken}',0,0),('b','s','Kept',1,'${twoTokens}',0,0);`);
    database.pragma("user_version = 4");
    migrateDatabase(database);
    const budget = (sql: string) => JSON.parse((database.prepare(sql).get() as { value: string }).value).tokenBudget;
    expect(budget("SELECT placement_json value FROM lorebook_entries WHERE id='a'")).toEqual({ unit: "fraction", value: 1 });
    expect(budget("SELECT placement_json value FROM lorebook_entries WHERE id='b'")).toEqual({ unit: "tokens", value: 2 });
    expect(budget("SELECT default_placement_json value FROM lorebook_categories")).toEqual({ unit: "fraction", value: 1 });
    expect(budget("SELECT subcontext_placement_json value FROM lorebook_categories")).toEqual({ unit: "fraction", value: 1 });
    database.close();
  });

  it("normalizes inline-generation history without removing branches", () => {
    const database = new Database(":memory:");
    migrateDatabase(database);
    database.exec(`INSERT INTO stories (id,title,current_node_id,initial_node_id,model_id,created_at,updated_at) VALUES ('s','Story','inline','root','demo',0,0);
      INSERT INTO history_nodes (id,story_id,parent_id,selected_child_id,kind,steps_json,checkpoint_json,sealed,created_at) VALUES
      ('root','s',NULL,'inline','root','[]','{"type":"doc","content":[]}',1,0),
      ('inline','s','root',NULL,'inline-generation','[]','{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Saved reply"}]}]}',1,1),
      ('sibling','s','root',NULL,'inline-generation','[]','{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Alternate reply"}]}]}',1,2);
      INSERT INTO ai_connections (id,name,kind,base_url,created_at,updated_at) VALUES ('connection','Local','llamacpp','http://localhost',0,0);
      INSERT INTO ai_models (connection_id,model_id,label,context_tokens,max_output_tokens,profile_json,discovered_json,updated_at) VALUES ('connection','model','Model',4096,256,'{"fim":true,"other":"kept"}','{}',0);`);
    database.pragma("user_version = 5");

    migrateDatabase(database);

    expect(database.prepare("SELECT id,parent_id,selected_child_id,kind,checkpoint_json FROM history_nodes ORDER BY created_at").all()).toEqual([
      {id:"root",parent_id:null,selected_child_id:"inline",kind:"root",checkpoint_json:'{"type":"doc","content":[]}'},
      {id:"inline",parent_id:"root",selected_child_id:null,kind:"generation",checkpoint_json:'{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Saved reply"}]}]}'},
      {id:"sibling",parent_id:"root",selected_child_id:null,kind:"generation",checkpoint_json:'{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Alternate reply"}]}]}'},
    ]);
    const model = database.prepare("SELECT profile_json FROM ai_models WHERE connection_id='connection'").get() as {profile_json:string};
    expect(JSON.parse(model.profile_json)).toEqual({other:"kept"});
    expect(database.pragma("user_version", { simple: true })).toBe(6);
    database.close();
  });
});
