import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { Packr } from "msgpackr";

declare global {
  var textStudioDb: Database.Database | undefined;
}

let directory = "";
let stories: typeof import("@/db/repositories/stories");
let lorebooks: typeof import("@/db/repositories/lorebook");
let database: typeof import("@/db/client");
let importRoute: typeof import("@/app/api/stories/import/route");
let storyRoute: typeof import("@/app/api/stories/[storyId]/route");
let documentText: typeof import("@/lib/editor/history").documentText;

async function upload(name: string, contents: string, type = "application/octet-stream") {
  const form = new FormData();
  form.append("file", new File([contents], name, { type }));
  return importRoute.POST(new NextRequest("http://localhost/api/stories/import", { method: "POST", body: form }));
}

beforeEach(async () => {
  directory = mkdtempSync(path.join(tmpdir(), "text-studio-import-"));
  process.env.DATABASE_URL = `file:${path.join(directory, "import.sqlite")}`;
  delete globalThis.textStudioDb;
  vi.resetModules();
  await import("@/db/migrate");
  stories = await import("@/db/repositories/stories");
  lorebooks = await import("@/db/repositories/lorebook");
  database = await import("@/db/client");
  importRoute = await import("@/app/api/stories/import/route");
  storyRoute = await import("@/app/api/stories/[storyId]/route");
  ({ documentText } = await import("@/lib/editor/history"));
});

afterEach(() => {
  database.db.close();
  delete globalThis.textStudioDb;
  delete process.env.DATABASE_URL;
  vi.resetModules();
  rmSync(directory, { recursive: true, force: true });
});

describe("story import route", () => {
  it("imports normalized plain text and empty files", async () => {
    const response = await upload("Example.txt", "First\r\n\r\nSecond.\r\n", "text/plain");
    expect(response.status).toBe(201);
    const imported = await response.json();
    expect(imported).toMatchObject({ title: "Example", shelfId: null });
    expect(documentText(stories.resolvedDocument(imported.id))).toBe("First\n\nSecond.\n");

    const emptyResponse = await upload(".txt", "", "text/plain");
    expect(emptyResponse.status).toBe(201);
    const empty = await emptyResponse.json();
    expect(empty.title).toBe("Untitled Story");
    expect(stories.resolvedDocument(empty.id)).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
  });

  it("imports app exports as independent current snapshots", async () => {
    const shelf = stories.createShelf("Source shelf") as { id: string };
    const source = stories.createStory({ title: "Exported", shelfId: shelf.id });
    const metadata = stories.updateStory(source.id, source.revision, {
      favorite: true,
      genre: "mystery",
      tags: ["rain"],
      memory: "Remember the cafe.",
      authorsNote: "Keep the tension high.",
      ephemeralContext: "One turn only.",
      systemPrompt: "Write precise prose.",
      prefill: "Then",
      generationSettings: { temperature: 0.7, topP: 0.8 },
      contextSettings: { order: ["memory"] },
    });
    const document = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Formatted", marks: [{ type: "bold" }] }, { type: "hardBreak" }, { type: "text", text: "story" }] }],
    };
    stories.commitDocument(source.id, metadata.revision, document);
    const exportResponse = await storyRoute.GET(new NextRequest(`http://localhost/api/stories/${source.id}`), { params: Promise.resolve({ storyId: source.id }) });
    const exported = JSON.stringify(await exportResponse.json());

    const firstResponse = await upload("export.json", exported, "application/json");
    const secondResponse = await upload("export.json", exported, "application/json");
    expect(firstResponse.status).toBe(201);
    expect(secondResponse.status).toBe(201);
    const first = await firstResponse.json();
    const second = await secondResponse.json();
    expect(new Set([source.id, first.id, second.id]).size).toBe(3);
    expect(first).toMatchObject({ title: "Exported", shelfId: null, favorite: true, memory: "Remember the cafe.", authors_note: "Keep the tension high.", generationSettings: { temperature: 0.7, topP: 0.8 } });
    expect(stories.resolvedDocument(first.id)).toEqual(document);
    expect(stories.resolvedDocument(second.id)).toEqual(document);

    stories.updateStory(first.id, first.revision, { title: "Changed import" });
    stories.deleteStory(second.id);
    expect(stories.getStory(source.id)?.title).toBe("Exported");
    expect(stories.resolvedDocument(source.id)).toEqual(document);
  });

  it("rejects malformed documents and rolls back persistence failures", async () => {
    const baselineStories = stories.listStories().length;
    const baselineHistory = (database.db.prepare("SELECT COUNT(*) AS count FROM history_nodes").get() as { count: number }).count;

    const malformed = await upload("broken.json", "{not json", "application/json");
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: "Invalid JSON story file." });
    const unsupported = await upload("bad.json", JSON.stringify({ story: { title: "Bad" }, document: { type: "doc", content: [{ type: "unsupported" }] } }), "application/json");
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toEqual({ error: "Invalid story document." });
    expect(stories.listStories()).toHaveLength(baselineStories);

    database.db.exec("CREATE TEMP TRIGGER abort_import_checkpoint BEFORE UPDATE OF checkpoint_json ON history_nodes BEGIN SELECT RAISE(ABORT, 'checkpoint failure'); END;");
    const failed = await upload("rollback.txt", "Must roll back", "text/plain");
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "Could not import story." });
    expect(stories.listStories()).toHaveLength(baselineStories);
    expect((database.db.prepare("SELECT COUNT(*) AS count FROM history_nodes").get() as { count: number }).count).toBe(baselineHistory);
  });

  it("imports the supplied current NovelAI document exactly", async () => {
    const fixture = readFileSync(path.resolve("tests/test-omp (2026-09-12T06_46_58.234Z).story"), "utf8");
    const response = await upload("test-omp.story", fixture);
    expect(response.status).toBe(201);
    const imported = await response.json();
    const document = stories.resolvedDocument(imported.id);
    const text = documentText(document);
    expect(imported).toMatchObject({ title: "test-omp", hasGenerated: true, mode: "storyteller" });
    expect((document.content as unknown[])).toHaveLength(19);
    expect(createHash("sha256").update(text, "utf8").digest("hex")).toBe("26ebdbb1ad1d055d1a0de866cc1129fc26a6154b384cd384046d1cb87d7f9dfb");
    expect(text).toContain("instantly.a asfasf");
    expect((document.content as { content?: unknown[] }[]).some((paragraph) => !paragraph.content?.length)).toBe(true);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("uses packed section order and rejects broken packed documents", async () => {
    const sections = new Map<number, { type: number; text: string; meta: Map<unknown, unknown> }>();
    sections.set(2, { type: 1, text: "Second", meta: new Map() });
    sections.set(1, { type: 1, text: "First", meta: new Map() });
    sections.set(3, { type: 1, text: "", meta: new Map() });
    const packed = new Packr({ mapsAsObjects: false }).pack({ sections, order: [1, 2, 3], history: { text: "UNSELECTED_HISTORY_SENTINEL" }, dirtySections: new Map(), step: 1 });
    const envelope = { storyContainerVersion: 1, metadata: { title: "Ordered" }, content: { document: Buffer.from(packed).toString("base64") } };
    const response = await upload("ordered.story", JSON.stringify(envelope));
    expect(response.status).toBe(201);
    const imported = await response.json();
    expect(documentText(stories.resolvedDocument(imported.id))).toBe("First\nSecond\n");
    expect(documentText(stories.resolvedDocument(imported.id))).not.toContain("UNSELECTED_HISTORY_SENTINEL");

    const count = stories.listStories().length;
    const corruptOrder = new Packr({ mapsAsObjects: false }).pack({ sections, order: [1, 99], history: {}, dirtySections: new Map(), step: 1 });
    const missingResponse = await upload("missing.story", JSON.stringify({ ...envelope, content: { document: Buffer.from(corruptOrder).toString("base64") } }));
    expect(missingResponse.status).toBe(400);
    const fixture = JSON.parse(readFileSync(path.resolve("tests/test-omp (2026-09-12T06_46_58.234Z).story"), "utf8"));
    const bytes = Buffer.from(fixture.content.document, "base64");
    fixture.content.document = bytes.subarray(0, bytes.length - 3).toString("base64");
    const truncatedResponse = await upload("truncated.story", JSON.stringify(fixture));
    expect(truncatedResponse.status).toBe(400);
    expect(stories.listStories()).toHaveLength(count);
  });

  it("imports fresh NovelAI context and lorebook references", async () => {
    const fixture = JSON.parse(readFileSync(path.resolve("tests/test-omp (2026-09-12T06_46_58.234Z).story"), "utf8"));
    fixture.content.context[0].text = "Imported memory";
    fixture.content.context[1].text = "Imported author's note";
    fixture.content.lorebook = {
      lorebookVersion: 6,
      entries: [
        { id: "entry-a", displayName: "Alpha", text: "Alpha text", keys: ["Alpha"], advancedConditions: [{ type: "lore", entryId: "entry-b" }] },
        { id: "entry-b", displayName: "Beta", text: "Beta text", keys: ["Beta"] },
      ],
      categories: [{ id: "category-a", name: "People", categoryDefaults: { text: "" }, subcontextSettings: {}, order: ["entry-a", "stale"] }],
      order: ["category-a", "entry-a", "entry-b", "stale"],
    };

    const firstResponse = await upload("lore.story", JSON.stringify(fixture));
    const secondResponse = await upload("lore.story", JSON.stringify(fixture));
    expect(firstResponse.status).toBe(201);
    expect(secondResponse.status).toBe(201);
    const first = await firstResponse.json();
    const second = await secondResponse.json();
    expect(stories.getStory(first.id)).toMatchObject({ memory: "Imported memory", authors_note: "Imported author's note" });
    expect(stories.getStory(second.id)).toMatchObject({ memory: "Imported memory", authors_note: "Imported author's note" });

    const firstBook = lorebooks.lorebook(first.id);
    const secondBook = lorebooks.lorebook(second.id);
    const firstAlpha = firstBook.entries.find((entry) => entry.name === "Alpha")!;
    const firstBeta = firstBook.entries.find((entry) => entry.name === "Beta")!;
    const secondAlpha = secondBook.entries.find((entry) => entry.name === "Alpha")!;
    const secondBeta = secondBook.entries.find((entry) => entry.name === "Beta")!;
    expect(firstAlpha.conditions[0]).toMatchObject({ type: "lore", entryId: firstBeta.id });
    expect(secondAlpha.conditions[0]).toMatchObject({ type: "lore", entryId: secondBeta.id });
    expect(new Set([firstAlpha.id, firstBeta.id, secondAlpha.id, secondBeta.id]).size).toBe(4);
    expect(firstBook.categories[0].id).not.toBe(secondBook.categories[0].id);
  });
});
