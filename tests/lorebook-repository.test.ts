import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fromV6ContextConfig, novelAILorebookV6Schema } from "@/lib/lorebook/export";
import type { LoreCategoryInput, LoreEntryInput, LorePlacement } from "@/domain/models";

const placement = { prefix: "[", suffix: "]", tokenBudget: { unit: "tokens", value: 512 }, reservedTokens: { unit: "tokens", value: 32 }, insertionOrder: 10, insertionPosition: -1, trimDirection: "end", maximumTrimType: "sentence", insertionType: "newline" } satisfies LorePlacement;
const categoryInput = { name: "Characters", entryHeader: "[Characters]", enabled: true, collapsed: true, useCategoryDefaults: true, createSubcontext: true, defaultPlacement: placement, subcontextPlacement: { ...placement, insertionOrder: 20 }, categoryBiasGroups: [{ phrases: ["name"], ensureSequenceFinish: true, generateOnce: false, bias: 2, enabled: true, whenInactive: true }] } satisfies LoreCategoryInput;
const entryInput = { name: "Elias", categoryId: null, text: "Elias carries a silver compass.", keys: ["Elias"], enabled: true, hidden: false, alwaysOn: false, cascadeActivation: true, searchRange: 1_000, contextOrder: 2, placement, conditions: [{ type: "true" }], phraseBiasGroups: [{ phrases: ["compass"], ensureSequenceFinish: false, generateOnce: true, bias: 1, enabled: true, whenInactive: false }] } satisfies LoreEntryInput;
let tempDirectory = "";
let repositories: typeof import("@/db/repositories/lorebook");
let stories: typeof import("@/db/repositories/stories");
let database: typeof import("@/db/client");

beforeAll(async () => {
  tempDirectory = mkdtempSync(path.join(tmpdir(), "text-studio-lorebook-"));
  process.env.DATABASE_URL = `file:${path.join(tempDirectory, "test.sqlite")}`;
  delete (globalThis as { textStudioDb?: unknown }).textStudioDb;
  vi.resetModules();
  await import("@/db/migrate");
  repositories = await import("@/db/repositories/lorebook");
  stories = await import("@/db/repositories/stories");
  database = await import("@/db/client");
});
afterAll(() => {
  database.db.close();
  delete (globalThis as { textStudioDb?: unknown }).textStudioDb;
  rmSync(tempDirectory, { recursive: true, force: true });
});

describe("lorebook repository", () => {
  it("round-trips every field and claims exactly one revision", () => {
    const story = stories.createStory({ title: "Repository" });
    const afterCategory = repositories.createLoreCategory(story.id, story.revision, categoryInput);
    const category = afterCategory.categories[0];
    const afterEntry = repositories.createLoreEntry(story.id, afterCategory.storyRevision, { ...entryInput, categoryId: category.id });
    expect(afterEntry.storyRevision).toBe(story.revision + 2);
    expect(afterEntry.categories[0]).toMatchObject(categoryInput);
    expect(afterEntry.entries[0]).toMatchObject({ ...entryInput, categoryId: category.id });
    const afterDelete = repositories.deleteLorebookItems(story.id, afterEntry.storyRevision, [category.id, afterEntry.entries[0].id], false);
    expect(afterDelete.storyRevision).toBe(story.revision + 3);
    expect(afterDelete.entries).toEqual([]);
    expect(afterDelete.categories).toEqual([]);
  });
  it("uncategorizes or deletes category children atomically", () => {
    const story = stories.createStory({ title: "Delete" });
    const createdCategory = repositories.createLoreCategory(story.id, story.revision, categoryInput);
    const createdEntry = repositories.createLoreEntry(story.id, createdCategory.storyRevision, { ...entryInput, categoryId: createdCategory.categories[0].id });
    const uncategorized = repositories.deleteLorebookItems(story.id, createdEntry.storyRevision, [createdCategory.categories[0].id], false);
    expect(uncategorized.entries[0].categoryId).toBeNull();
    const nextCategory = repositories.createLoreCategory(story.id, uncategorized.storyRevision, categoryInput);
    const nextEntry = repositories.updateLoreEntry(story.id, nextCategory.storyRevision, uncategorized.entries[0].id, { ...entryInput, categoryId: nextCategory.categories[0].id });
    const deleted = repositories.deleteLorebookItems(story.id, nextEntry.storyRevision, [nextCategory.categories[0].id], true);
    expect(deleted.entries).toEqual([]);
  });
  it("rejects stale writes, invalid orders, and missing targets", () => {
    const story = stories.createStory({ title: "Conflict" });
    const first = repositories.createLoreCategory(story.id, story.revision, categoryInput);
    expect(() => repositories.createLoreCategory(story.id, story.revision, categoryInput)).toThrow("REVISION_CONFLICT");
    expect(() => repositories.reorderLorebook(story.id, first.storyRevision, [])).toThrow("Invalid lorebook order");
    expect(() => repositories.updateLoreEntry(story.id, first.storyRevision, crypto.randomUUID(), entryInput)).toThrow("Lorebook entry not found");
    expect(stories.getStory(story.id)?.revision).toBe(first.storyRevision);
  });
  it("classifies missing stories for every mutation branch", () => {
    const missing = crypto.randomUUID();
    expect(() => repositories.createLoreCategory(missing, 0, categoryInput)).toThrow("Story not found");
    expect(() => repositories.createLoreEntry(missing, 0, entryInput)).toThrow("Story not found");
    expect(() => repositories.reorderLorebook(missing, 0, [])).toThrow("Story not found");
    expect(() => repositories.deleteLorebookItems(missing, 0, [crypto.randomUUID()], false)).toThrow("Story not found");
    expect(() => repositories.importLorebook(missing, 0, novelAILorebookV6Schema.parse({ lorebookVersion: 6, entries: [], categories: [], order: [] }))).toThrow("Story not found");
  });
  it("imports V6 activation, category flags, bias groups, and placements", () => {
    const story = stories.createStory({ title: "V6" });
    const fixture = novelAILorebookV6Schema.parse({ lorebookVersion: 6, order: ["category", "entry"], categories: [{ id: "category", name: "Characters", enabled: true, useCategoryDefaults: true, createSubcontext: false, categoryDefaults: { text: "[Characters]", contextConfig: { prefix: "[", suffix: "]", tokenBudget: 10, reservedTokens: 2, budgetPriority: 5, trimDirection: "trimTop", maximumTrimType: "sentence", insertionType: "newline", insertionPosition: -1 } }, subcontextSettings: {}, categoryBiasGroups: [{ phrases: ["name"], ensureSequenceFinish: false, generateOnce: true, bias: 1, enabled: true, whenInactive: false }] }], entries: [{ id: "entry", displayName: "Elias", text: "Compass", keys: ["Elias"], searchRange: 1000, enabled: true, forceActivation: true, nonStoryActivatable: true, category: "category", contextConfig: { prefix: "", suffix: "", tokenBudget: 8, reservedTokens: 0, budgetPriority: 4, trimDirection: "trimBottom", maximumTrimType: "sentence", insertionType: "newline", insertionPosition: -1 }, loreBiasGroups: [], advancedConditions: [{ type: "true" }] }] });
    const imported = repositories.importLorebook(story.id, story.revision, fixture);
    expect(imported.categories[0]).toMatchObject({ entryHeader: "[Characters]", useCategoryDefaults: true, createSubcontext: false });
    expect(imported.entries[0]).toMatchObject({ alwaysOn: true, cascadeActivation: true, hidden: false, categoryId: "category", conditions: [{ type: "true" }] });
    expect(imported.entries[0].placement?.trimDirection).toBe("end");
    expect(fromV6ContextConfig({ tokenBudget: 1 })?.tokenBudget).toEqual({ unit: "fraction", value: 1 });
    expect(fromV6ContextConfig({ tokenBudget: 2 })?.tokenBudget).toEqual({ unit: "tokens", value: 2 });
  });
  it("normalizes legacy scalar condition JSON to a condition array", () => {
    const story = stories.createStory({ title: "Legacy conditions" });
    const created = repositories.createLoreEntry(story.id, story.revision, entryInput);
    database.db.prepare("UPDATE lorebook_entries SET conditions_json=? WHERE id=?").run(JSON.stringify({ type: "true" }), created.entries[0].id);
    expect(repositories.lorebook(story.id).entries[0].conditions).toEqual([{ type: "true" }]);
  });
  it("duplicates documents, settings, and lorebook references independently", () => {
    const source = stories.createStory({ title: "Original" });
    const metadata = stories.updateStory(source.id, source.revision, {
      favorite: true,
      memory: "Source memory",
      authorsNote: "Source note",
      ephemeralContext: "Source ephemeral context",
      systemPrompt: "Source system prompt",
      prefill: "Continue",
      genre: "fantasy",
      tags: ["character"],
      modelId: "demo",
      generationSettings: { temperature: 0.6 },
      contextSettings: { order: ["memory"] },
    });
    const document = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Styled source", marks: [{ type: "italic" }] }] }],
    };
    const committed = stories.commitDocument(source.id, metadata.revision, document);
    const withCategory = repositories.createLoreCategory(source.id, committed.story.revision, categoryInput);
    const categoryId = withCategory.categories[0].id;
    const withBeta = repositories.createLoreEntry(source.id, withCategory.storyRevision, { ...entryInput, name: "Beta", categoryId });
    const beta = withBeta.entries.find((entry) => entry.name === "Beta")!;
    const withAlpha = repositories.createLoreEntry(source.id, withBeta.storyRevision, {
      ...entryInput,
      name: "Alpha",
      categoryId,
      conditions: [{ type: "lore", entryId: beta.id }],
    });

    const copy = stories.duplicateStory(source.id);
    expect(copy).toMatchObject({
      title: "Original (copy)",
      favorite: true,
      memory: "Source memory",
      authors_note: "Source note",
      ephemeral_context: "Source ephemeral context",
      system_prompt: "Source system prompt",
    });
    expect(stories.resolvedDocument(copy.id)).toEqual(document);
    const copiedBook = repositories.lorebook(copy.id);
    const copiedAlpha = copiedBook.entries.find((entry) => entry.name === "Alpha")!;
    const copiedBeta = copiedBook.entries.find((entry) => entry.name === "Beta")!;
    expect(copiedAlpha.id).not.toBe(withAlpha.entries.find((entry) => entry.name === "Alpha")!.id);
    expect(copiedAlpha.conditions[0]).toMatchObject({ type: "lore", entryId: copiedBeta.id });

    stories.updateStory(copy.id, copy.revision, { memory: "Changed copy" });
    stories.deleteStory(copy.id);
    expect(stories.getStory(source.id)).toMatchObject({ memory: "Source memory", authors_note: "Source note" });
    expect(stories.resolvedDocument(source.id)).toEqual(document);
    expect(repositories.lorebook(source.id).entries).toHaveLength(2);
  });
  it("remaps opaque colliding IDs and nested lore dependencies",()=>{
    const fixture=novelAILorebookV6Schema.parse({lorebookVersion:6,categories:[{id:"characters",name:"Characters"}],entries:[{id:"mara",displayName:"Mara",category:"characters"},{id:"dependent",displayName:"Dependent",category:"characters",advancedConditions:[{type:"and",children:[{type:"lore",entryId:"mara"}]}]}],order:["characters","mara","dependent"]});
    const first=stories.createStory({title:"First"}),firstBook=repositories.importLorebook(first.id,first.revision,fixture),second=stories.createStory({title:"Second"}),secondBook=repositories.importLorebook(second.id,second.revision,fixture);
    const firstMara=firstBook.entries.find((entry)=>entry.name==="Mara")!,secondMara=secondBook.entries.find((entry)=>entry.name==="Mara")!,dependent=secondBook.entries.find((entry)=>entry.name==="Dependent")!;
    expect(secondMara.id).not.toBe(firstMara.id);expect(secondBook.categories[0].id).not.toBe(firstBook.categories[0].id);expect(dependent.conditions).toEqual([{type:"and",children:[{type:"lore",entryId:secondMara.id}]}]);
  });
});
