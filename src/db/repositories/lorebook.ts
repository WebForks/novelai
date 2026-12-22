import { randomUUID } from "node:crypto";
import { placementSchema, type LoreCategory, type LoreCategoryInput, type LoreEntry, type LoreEntryInput, type LorePlacement, type LorebookData } from "@/domain/models";
import { fromV6ContextConfig, type NovelAILorebookV6 } from "@/lib/lorebook/export";
import { db } from "../client";

const time = () => Date.now();
type RawRow = Record<string, any>;

function safeParse<T>(raw: string | null | undefined, fallback: T): T {
  try { return raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
}
function placement(raw: string | null | undefined): LorePlacement | null {
  const value = safeParse<unknown>(raw, null);
  const parsed = placementSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
function remapConditions(value:unknown,ids:Map<string,string>):unknown{
  if(Array.isArray(value))return value.map((item)=>remapConditions(item,ids));
  if(!value||typeof value!=="object")return value;
  const object={...(value as Record<string,unknown>)};
  if(object.type==="lore"&&typeof object.entryId==="string")object.entryId=ids.get(object.entryId)??object.entryId;
  for(const[key,item]of Object.entries(object))if(key!=="entryId")object[key]=remapConditions(item,ids);
  return object;
}
function data(storyId: string): LorebookData {
  const story = db.prepare("SELECT revision FROM stories WHERE id=?").get(storyId) as { revision: number } | undefined;
  if (!story) throw new Error("Story not found");
  const categories = (db.prepare("SELECT * FROM lorebook_categories WHERE story_id=? ORDER BY position,name").all(storyId) as RawRow[]).map((row): LoreCategory => ({
    id: row.id, name: row.name, entryHeader: row.entry_header, collapsed: Boolean(row.collapsed), enabled: Boolean(row.enabled),
    useCategoryDefaults: Boolean(row.use_category_defaults), createSubcontext: Boolean(row.create_subcontext),
    defaultPlacement: placement(row.default_placement_json), subcontextPlacement: placement(row.subcontext_placement_json),
    categoryBiasGroups: safeParse(row.phrase_bias_groups_json, []), position: row.position, createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  const entries = (db.prepare("SELECT e.*,i.updated_at AS image_updated_at FROM lorebook_entries e LEFT JOIN lorebook_entry_images i ON i.entry_id=e.id WHERE e.story_id=? ORDER BY e.position,e.name").all(storyId) as RawRow[]).map((row): LoreEntry => {
    const parsedConditions = safeParse<unknown>(row.conditions_json, []);
    return {
      id: row.id, categoryId: row.category_id, name: row.name, position: row.position, enabled: Boolean(row.enabled), hidden: Boolean(row.hidden), alwaysOn: Boolean(row.always_on), cascadeActivation: Boolean(row.cascade_activation), keyRelative:Boolean(row.key_relative),
      text: row.text, keys: safeParse(row.keys_json, []), searchRange: row.search_range, contextOrder: row.context_order ?? null, placement: placement(row.placement_json),
      conditions: Array.isArray(parsedConditions) ? parsedConditions : parsedConditions ? [parsedConditions] : [], phraseBiasGroups: safeParse(row.phrase_bias_groups_json, []), createdAt: row.created_at, updatedAt: row.updated_at, imageUpdatedAt: row.image_updated_at ?? null,
    };
  });
  return { storyRevision: story.revision, categories, entries };
}
export function lorebook(storyId: string) { return data(storyId); }

// Entry images live beside the entry, outside its revisioned fields, so attaching one never conflicts with editor saves.
export const LORE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const LORE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
function matchesImageSignature(mime: string, bytes: Buffer): boolean {
  if (mime === "image/png") return bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (mime === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === "image/gif") return bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38;
  if (mime === "image/webp") return bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
  return false;
}
export function entryImage(storyId: string, entryId: string) { return db.prepare("SELECT mime,data,updated_at FROM lorebook_entry_images WHERE entry_id=? AND story_id=?").get(entryId, storyId) as { mime: string; data: Buffer; updated_at: number } | undefined; }
export function setEntryImage(storyId: string, entryId: string, mime: string, bytes: Buffer) {
  if (!LORE_IMAGE_TYPES.has(mime)) throw new Error("Unsupported image type");
  if (bytes.length === 0) throw new Error("Image is empty");
  if (bytes.length > LORE_IMAGE_MAX_BYTES) throw new Error("Image is larger than 2 MB");
  if (!matchesImageSignature(mime, bytes)) throw new Error("Image data does not match declared type");
  if (!db.prepare("SELECT 1 FROM lorebook_entries WHERE id=? AND story_id=?").get(entryId, storyId)) throw new Error("Lorebook entry not found");
  const now = time();
  db.prepare("INSERT INTO lorebook_entry_images (entry_id,story_id,mime,data,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(entry_id) DO UPDATE SET mime=excluded.mime,data=excluded.data,updated_at=excluded.updated_at").run(entryId, storyId, mime, bytes, now);
  return now;
}
export function deleteEntryImage(storyId: string, entryId: string) { return db.prepare("DELETE FROM lorebook_entry_images WHERE entry_id=? AND story_id=?").run(entryId, storyId).changes > 0; }

function claimRevision(storyId: string, expectedRevision: number, updatedAt: number) {
  const result = db.prepare("UPDATE stories SET revision=revision+1,updated_at=? WHERE id=? AND revision=?").run(updatedAt, storyId, expectedRevision);
  if (result.changes) return;
  if (!db.prepare("SELECT 1 FROM stories WHERE id=?").get(storyId)) throw new Error("Story not found");
  throw new Error("REVISION_CONFLICT");
}
function categoryExists(storyId: string, categoryId: string | null) {
  if (categoryId && !db.prepare("SELECT 1 FROM lorebook_categories WHERE id=? AND story_id=?").get(categoryId, storyId)) throw new Error("Lorebook category not found");
}
function resultOf<T>(work: () => T) { return db.transaction(work)(); }
function categoryJson(input: LoreCategoryInput) {
  return [input.name, input.entryHeader, Number(input.enabled), Number(input.collapsed), Number(input.useCategoryDefaults), Number(input.createSubcontext), JSON.stringify(input.defaultPlacement), JSON.stringify(input.subcontextPlacement), JSON.stringify(input.categoryBiasGroups)] as const;
}

export function createLoreEntry(storyId: string, expectedRevision: number, input: LoreEntryInput) {
  const entryId = randomUUID(), now = time();
  return resultOf(() => {
    claimRevision(storyId, expectedRevision, now);
    categoryExists(storyId, input.categoryId);
    const position = (db.prepare("SELECT COALESCE(MAX(position),-1)+1 AS position FROM lorebook_entries WHERE story_id=?").get(storyId) as { position: number }).position;
    db.prepare("INSERT INTO lorebook_entries (id,story_id,category_id,name,position,enabled,hidden,always_on,cascade_activation,key_relative,text,keys_json,search_range,context_order,placement_json,conditions_json,phrase_bias_groups_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(entryId, storyId, input.categoryId, input.name, position, Number(input.enabled), Number(input.hidden), Number(input.alwaysOn), Number(input.cascadeActivation), Number(input.keyRelative??false), input.text, JSON.stringify(input.keys), input.searchRange, input.contextOrder ?? null, JSON.stringify(input.placement), JSON.stringify(input.conditions), JSON.stringify(input.phraseBiasGroups), now, now);
    return data(storyId);
  });
}
export function updateLoreEntry(storyId: string, expectedRevision: number, entryId: string, input: LoreEntryInput) {
  const now = time();
  return resultOf(() => {
    claimRevision(storyId, expectedRevision, now);
    categoryExists(storyId, input.categoryId);
    const changes = db.prepare("UPDATE lorebook_entries SET name=?,category_id=?,text=?,keys_json=?,enabled=?,hidden=?,always_on=?,cascade_activation=?,key_relative=?,search_range=?,context_order=?,placement_json=?,conditions_json=?,phrase_bias_groups_json=?,updated_at=? WHERE id=? AND story_id=?").run(input.name, input.categoryId, input.text, JSON.stringify(input.keys), Number(input.enabled), Number(input.hidden), Number(input.alwaysOn), Number(input.cascadeActivation), Number(input.keyRelative??false),input.searchRange, input.contextOrder ?? null, JSON.stringify(input.placement), JSON.stringify(input.conditions), JSON.stringify(input.phraseBiasGroups), now, entryId, storyId).changes;
    if (changes !== 1) throw new Error("Lorebook entry not found");
    return data(storyId);
  });
}
export function createLoreCategory(storyId: string, expectedRevision: number, input: LoreCategoryInput) {
  const categoryId = randomUUID(), now = time();
  return resultOf(() => {
    claimRevision(storyId, expectedRevision, now);
    const position = (db.prepare("SELECT COALESCE(MAX(position),-1)+1 AS position FROM lorebook_categories WHERE story_id=?").get(storyId) as { position: number }).position;
    db.prepare("INSERT INTO lorebook_categories (id,story_id,name,position,collapsed,enabled,entry_header,use_category_defaults,create_subcontext,default_placement_json,subcontext_placement_json,phrase_bias_groups_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(categoryId, storyId, input.name, position, Number(input.collapsed), Number(input.enabled), input.entryHeader, Number(input.useCategoryDefaults), Number(input.createSubcontext), JSON.stringify(input.defaultPlacement), JSON.stringify(input.subcontextPlacement), JSON.stringify(input.categoryBiasGroups), now, now);
    return data(storyId);
  });
}
export function updateLoreCategory(storyId: string, expectedRevision: number, categoryId: string, input: LoreCategoryInput) {
  const now = time();
  return resultOf(() => {
    claimRevision(storyId, expectedRevision, now);
    const changes = db.prepare("UPDATE lorebook_categories SET name=?,entry_header=?,enabled=?,collapsed=?,use_category_defaults=?,create_subcontext=?,default_placement_json=?,subcontext_placement_json=?,phrase_bias_groups_json=?,updated_at=? WHERE id=? AND story_id=?").run(...categoryJson(input), now, categoryId, storyId).changes;
    if (changes !== 1) throw new Error("Lorebook category not found");
    return data(storyId);
  });
}

export function deleteLorebookItems(storyId: string, expectedRevision: number, ids: string[], deleteContainingEntries: boolean) {
  if (!ids.length) return data(storyId);
  const uniqueIds = [...new Set(ids)], marks = uniqueIds.map(() => "?").join(","), now = time();
  return resultOf(() => {
    claimRevision(storyId, expectedRevision, now);
    const entries = db.prepare(`SELECT id FROM lorebook_entries WHERE story_id=? AND id IN (${marks})`).all(storyId, ...uniqueIds) as { id: string }[];
    const categories = db.prepare(`SELECT id FROM lorebook_categories WHERE story_id=? AND id IN (${marks})`).all(storyId, ...uniqueIds) as { id: string }[];
    if (entries.length + categories.length !== uniqueIds.length) throw new Error("Lorebook item not found");
    const categoryIds = categories.map(({ id }) => id);
    if (categoryIds.length) {
      const categoryMarks = categoryIds.map(() => "?").join(",");
      if (deleteContainingEntries) db.prepare(`DELETE FROM lorebook_entries WHERE story_id=? AND category_id IN (${categoryMarks})`).run(storyId, ...categoryIds);
      else db.prepare(`UPDATE lorebook_entries SET category_id=NULL,updated_at=? WHERE story_id=? AND category_id IN (${categoryMarks})`).run(now, storyId, ...categoryIds);
    }
    if (entries.length) db.prepare(`DELETE FROM lorebook_entries WHERE story_id=? AND id IN (${entries.map(() => "?").join(",")})`).run(storyId, ...entries.map(({ id }) => id));
    if (categoryIds.length) db.prepare(`DELETE FROM lorebook_categories WHERE story_id=? AND id IN (${categoryIds.map(() => "?").join(",")})`).run(storyId, ...categoryIds);
    return data(storyId);
  });
}
export function deleteLoreEntries(storyId: string, expectedRevision: number, ids: string[]) { return deleteLorebookItems(storyId, expectedRevision, ids, false); }
export function deleteLoreCategories(storyId: string, expectedRevision: number, ids: string[], deleteEntries = false) { return deleteLorebookItems(storyId, expectedRevision, ids, deleteEntries); }

export function reorderLorebook(storyId: string, expectedRevision: number, order: string[]) {
  const now = time();
  return resultOf(() => {
    claimRevision(storyId, expectedRevision, now);
    const current = [...(db.prepare("SELECT id FROM lorebook_entries WHERE story_id=?").all(storyId) as { id: string }[]), ...(db.prepare("SELECT id FROM lorebook_categories WHERE story_id=?").all(storyId) as { id: string }[])].map(({ id }) => id);
    if (order.length !== current.length || new Set(order).size !== order.length || order.some((id) => !current.includes(id))) throw new Error("Invalid lorebook order");
    for (const [position, id] of order.entries()) {
      const table = db.prepare("SELECT 1 FROM lorebook_entries WHERE id=? AND story_id=?").get(id, storyId) ? "lorebook_entries" : "lorebook_categories";
      if (db.prepare(`UPDATE ${table} SET position=?,updated_at=? WHERE id=? AND story_id=?`).run(position, now, id, storyId).changes !== 1) throw new Error("Lorebook item not found");
    }
    return data(storyId);
  });
}

export function importLorebook(storyId: string, expectedRevision: number, parsed: NovelAILorebookV6) {
  const now = time();
  if (new Set(parsed.categories.map((category) => category.id)).size !== parsed.categories.length) throw new Error("Lorebook contains duplicate category IDs");
  if (new Set(parsed.entries.map((entry) => entry.id)).size !== parsed.entries.length) throw new Error("Lorebook contains duplicate entry IDs");
  const categoryIdSet = new Set(parsed.categories.map((category) => category.id));
  if (parsed.entries.some((entry) => categoryIdSet.has(entry.id))) throw new Error("Lorebook entry and category IDs must be distinct");
  return resultOf(() => {
    claimRevision(storyId, expectedRevision, now);
    const existingEntryIds = new Set((db.prepare("SELECT id FROM lorebook_entries WHERE story_id=?").all(storyId) as { id: string }[]).map((row) => row.id));
    const existingCategoryIds = new Set((db.prepare("SELECT id FROM lorebook_categories WHERE story_id=?").all(storyId) as { id: string }[]).map((row) => row.id));
    const categoryIds = new Map<string, string>();
    for (const [index, value] of parsed.categories.entries()) {
      const owned = db.prepare("SELECT story_id FROM lorebook_categories WHERE id=?").get(value.id) as { story_id: string } | undefined;
      const collidesEntry = existingEntryIds.has(value.id);
      const id = (owned && owned.story_id !== storyId) || collidesEntry ? randomUUID() : value.id;
      categoryIds.set(value.id, id);
      existingCategoryIds.add(id);
      const input: LoreCategoryInput = { name: value.name.slice(0, 160) || "Imported Category", entryHeader: value.categoryDefaults.text.slice(0, 2_000), enabled: value.enabled, collapsed: Boolean(value.textStudioCollapsed), useCategoryDefaults: value.useCategoryDefaults, createSubcontext: value.createSubcontext, defaultPlacement: fromV6ContextConfig(value.categoryDefaults.contextConfig), subcontextPlacement: fromV6ContextConfig(value.subcontextSettings.contextConfig), categoryBiasGroups: value.categoryBiasGroups };
      const position = parsed.order.indexOf(value.id) >= 0 ? parsed.order.indexOf(value.id) : index;
      if (owned?.story_id === storyId && !collidesEntry) db.prepare("UPDATE lorebook_categories SET name=?,entry_header=?,enabled=?,collapsed=?,use_category_defaults=?,create_subcontext=?,default_placement_json=?,subcontext_placement_json=?,phrase_bias_groups_json=?,position=?,updated_at=? WHERE id=? AND story_id=?").run(...categoryJson(input), position, now, id, storyId);
      else db.prepare("INSERT INTO lorebook_categories (id,story_id,name,position,collapsed,enabled,entry_header,use_category_defaults,create_subcontext,default_placement_json,subcontext_placement_json,phrase_bias_groups_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, storyId, input.name, position, Number(input.collapsed), Number(input.enabled), input.entryHeader, Number(input.useCategoryDefaults), Number(input.createSubcontext), JSON.stringify(input.defaultPlacement), JSON.stringify(input.subcontextPlacement), JSON.stringify(input.categoryBiasGroups), now, now);
    }
    const entryIds = new Map(parsed.entries.map((value) => {
      const owned = db.prepare("SELECT story_id FROM lorebook_entries WHERE id=?").get(value.id) as { story_id: string } | undefined;
      const collidesCategory = existingCategoryIds.has(value.id);
      return [value.id, (owned && owned.story_id !== storyId) || collidesCategory ? randomUUID() : value.id] as const;
    }));
    for (const [index, value] of parsed.entries.entries()) {
      const owned = db.prepare("SELECT story_id,hidden FROM lorebook_entries WHERE id=?").get(value.id) as { story_id: string; hidden: number } | undefined;
      const id = entryIds.get(value.id)!;
      const updating = owned?.story_id === storyId && id === value.id;
      const input: LoreEntryInput = { name: value.displayName.slice(0, 160) || "Imported Entry", categoryId: categoryIds.get(value.category) ?? null, text: value.text, keys: value.keys, enabled: value.enabled, hidden: updating ? Boolean(owned.hidden) : Boolean(value.textStudioHidden), alwaysOn: value.forceActivation, cascadeActivation: value.nonStoryActivatable, keyRelative: value.keyRelative, searchRange: value.searchRange, contextOrder: value.textStudioContextOrder ?? null, placement: fromV6ContextConfig(value.contextConfig), conditions: remapConditions(value.advancedConditions, entryIds) as LoreEntryInput["conditions"], phraseBiasGroups: value.loreBiasGroups };
      const position = parsed.order.indexOf(value.id) >= 0 ? parsed.order.indexOf(value.id) : index;
      // NovelAI files carry no context order, so re-importing one keeps the tiers already set here.
      if (updating) db.prepare("UPDATE lorebook_entries SET name=?,category_id=?,text=?,keys_json=?,enabled=?,hidden=?,always_on=?,cascade_activation=?,key_relative=?,search_range=?,context_order=COALESCE(?,context_order),placement_json=?,conditions_json=?,phrase_bias_groups_json=?,position=?,updated_at=? WHERE id=? AND story_id=?").run(input.name, input.categoryId, input.text, JSON.stringify(input.keys), Number(input.enabled), Number(input.hidden), Number(input.alwaysOn), Number(input.cascadeActivation), Number(input.keyRelative ?? false), input.searchRange, input.contextOrder ?? null, JSON.stringify(input.placement), JSON.stringify(input.conditions), JSON.stringify(input.phraseBiasGroups), position, now, id, storyId);
      else db.prepare("INSERT INTO lorebook_entries (id,story_id,category_id,name,position,enabled,hidden,always_on,cascade_activation,key_relative,text,keys_json,search_range,context_order,placement_json,conditions_json,phrase_bias_groups_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, storyId, input.categoryId, input.name, position, Number(input.enabled), Number(input.hidden), Number(input.alwaysOn), Number(input.cascadeActivation), Number(input.keyRelative ?? false), input.text, JSON.stringify(input.keys), input.searchRange, input.contextOrder ?? null, JSON.stringify(input.placement), JSON.stringify(input.conditions), JSON.stringify(input.phraseBiasGroups), now, now);
    }
    return data(storyId);
  });
}
