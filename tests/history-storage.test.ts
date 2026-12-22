import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { readSseEvents } from "@/lib/ai/sse";

declare global { var textStudioDb: Database.Database | undefined }
const documentWith = (...paragraphs: string[]) => ({ type: "doc", content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) });

describe("history storage", () => {
  let directory = "";
  afterEach(() => { globalThis.textStudioDb?.close(); delete globalThis.textStudioDb; delete process.env.DATABASE_URL; vi.resetModules(); if (directory) rmSync(directory, { recursive: true, force: true }); });
  async function setup() {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-storage-"));
    process.env.DATABASE_URL = `file:${path.join(directory, "storage.sqlite")}`;
    const stories = await import("@/db/repositories/stories"), route = await import("@/app/api/stories/[storyId]/generate/route");
    let story = stories.createStory({ title: "Storage" });
    story = stories.commitDocument(story.id, story.revision, documentWith("Mara opens the blue door.")).story;
    const generate = async (kind: "generation" | "retry" = "generation") => {
      const current = stories.getStory(story.id)!;
      const response = await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: crypto.randomUUID(), expectedRevision: current.revision, baseNodeId: current.currentNodeId, kind }) }), { params: Promise.resolve({ storyId: story.id }) });
      const events = [];
      for await (const record of readSseEvents(response.body!)) events.push(JSON.parse(record.data));
      const done = events.at(-1);
      expect(done).toMatchObject({ type: "done" });
      return { ...done, meta: events[0] } as { nodeId: string; snapshot: { document: Record<string, unknown> }; meta: Record<string, unknown> };
    };
    return { stories, story, generate };
  }

  it("saves a generation as the steps that add its reply, with a full copy only where the branch is due one", async () => {
    const { stories, story, generate } = await setup();
    const first = await generate();
    const stored = () => new Map(stories.getNodes(story.id).map((node) => [node.id, node]));
    const firstNode = stored().get(first.nodeId)!;
    expect(firstNode.kind).toBe("generation");
    expect(firstNode.checkpointJson).toBeNull();
    expect(JSON.parse(firstNode.stepsJson)).toHaveLength(1);
    expect(firstNode.stepsJson).toContain("The door opened, and the room fell silent.");
    expect(firstNode.stepsJson).not.toContain("Mara opens the blue door.");
    expect(stories.resolvedDocument(story.id)).toEqual(first.snapshot.document);
    // A retry is a sibling built from the same parent, and each alternative replays to its own reply.
    const retry = await generate("retry");
    expect(stored().get(retry.nodeId)!.parentId).toBe(firstNode.parentId);
    expect(stories.resolvedDocument(story.id, first.nodeId)).toEqual(first.snapshot.document);
    expect(stories.resolvedDocument(story.id, retry.nodeId)).toEqual(retry.snapshot.document);
    expect(JSON.stringify(retry.snapshot.document)).toContain("A second knock sounded beyond the glass.");
    // Down a long branch, every CHECKPOINT_INTERVAL-th node keeps a full copy, so a replay never applies more than that many nodes of steps.
    const { CHECKPOINT_INTERVAL } = await import("@/lib/editor/history");
    let current = stories.getStory(story.id)!;
    for (let index = 0; index < CHECKPOINT_INTERVAL + 5; index++) current = stories.commitDocument(story.id, current.revision, documentWith("Mara opens the blue door.", `Edit ${index}.`)).story;
    const last = await generate();
    expect(stories.resolvedDocument(story.id)).toEqual(last.snapshot.document);
    const nodes = stored(), depthOf = (nodeId: string) => { let depth = 0, node = nodes.get(nodeId); while (node?.parentId) { depth++; node = nodes.get(node.parentId); } return depth; };
    const checkpointDepths = [...nodes.values()].filter((node) => node.checkpointJson).map((node) => depthOf(node.id)).sort((a, b) => a - b);
    expect(checkpointDepths).toEqual([0, CHECKPOINT_INTERVAL]);
    for (const node of nodes.values()) expect(() => stories.resolvedDocument(story.id, node.id)).not.toThrow();
  });

  it("lists history from row headers and keeps each generation's metadata and prompt", async () => {
    const { stories, story, generate } = await setup();
    const reply = await generate();
    const entries = stories.historyEntries(story.id), byKind = (kind: string) => entries.filter((entry) => entry.kind === kind);
    expect(byKind("root")).toMatchObject([{ hasCheckpoint: true, hasContextSnapshot: false, generationMetadataJson: null }]);
    expect(byKind("user-edit")).toMatchObject([{ hasCheckpoint: false, hasContextSnapshot: false, generationMetadataJson: null }]);
    const [generation] = byKind("generation");
    expect(generation).toMatchObject({ id: reply.nodeId, hasCheckpoint: false, hasContextSnapshot: true });
    expect(JSON.parse(generation.generationMetadataJson!)).toMatchObject({ finishReason: expect.any(String) });
    // Read again from the metadata cache, the listing is unchanged.
    expect(stories.historyEntries(story.id)).toEqual(entries);
    expect(stories.storySnapshot(story.id).nodes.find((node) => node.id === reply.nodeId)?.generationMetadata).toEqual(JSON.parse(generation.generationMetadataJson!));
    const context = await import("@/app/api/stories/[storyId]/context/route");
    const last = await context.GET(new NextRequest(`http://localhost/api/stories/${story.id}/context`), { params: Promise.resolve({ storyId: story.id }) });
    expect(last.status).toBe(200);
    expect(JSON.stringify((await last.json()).messages)).toContain("Mara opens the blue door.");
  });

  it("starts a retry's stream from the text before the reply it replaces, without sending the prompt", async () => {
    const { stories, story, generate } = await setup();
    const first = await generate();
    expect(first.meta).toMatchObject({ type: "meta", nodeId: first.nodeId, responseSettings: expect.any(Object) });
    expect(first.meta).not.toHaveProperty("context");
    expect(first.meta).not.toHaveProperty("baseDocument");
    const prompt = stories.storySnapshot(story.id).nodes.find((node) => node.id === first.nodeId)!.parentId!;
    const retry = await generate("retry");
    expect(retry.meta).not.toHaveProperty("context");
    expect(retry.meta.baseDocument).toEqual(stories.resolvedDocument(story.id, prompt));
  });

  it("previews the reply each alternative added", async () => {
    const { story, generate } = await setup();
    const first = await generate(), retry = await generate("retry");
    const route = await import("@/app/api/stories/[storyId]/history/route");
    const response = await route.GET(new NextRequest(`http://localhost/api/stories/${story.id}/history?previews=${first.nodeId},${retry.nodeId},not-a-node`), { params: Promise.resolve({ storyId: story.id }) });
    expect(await response.json()).toEqual({ previews: { [first.nodeId]: "The door opened, and the room fell silent.", [retry.nodeId]: "A second knock sounded beyond the glass." } });
    const snapshot = await route.GET(new NextRequest(`http://localhost/api/stories/${story.id}/history`), { params: Promise.resolve({ storyId: story.id }) });
    expect((await snapshot.json()).story.currentNodeId).toBe(retry.nodeId);
  });

  it("validates an archive by replaying each node once and rejects broken history", async () => {
    const { stories, story, generate } = await setup();
    await generate();
    await generate("retry");
    const native = await import("@/lib/import-export/native-story"), importer = await import("@/db/repositories/native-import"), history = await import("@/lib/editor/history");
    const archive = native.buildNativeStory(story.id);
    expect(archive.nodes.filter((node) => node.kind === "generation" && !node.checkpoint)).toHaveLength(2);
    const copy = importer.importNativeStory(archive);
    expect(history.documentText(stories.resolvedDocument(copy.id))).toBe(history.documentText(stories.resolvedDocument(story.id)));
    const root = archive.nodes.find((node) => node.parentId === null)!, edit = archive.nodes.find((node) => node.kind === "user-edit")!;
    const changed = (change: (node: (typeof archive.nodes)[number]) => object) => ({ ...archive, nodes: archive.nodes.map((node) => ({ ...node, ...change(node) })) });
    expect(() => native.validateNativeStory(changed((node) => node.id === root.id ? { checkpoint: null } : {}))).toThrow("History checkpoint missing");
    expect(() => native.validateNativeStory(changed((node) => node.id === edit.id ? { steps: [{ stepType: "replace", from: 9_999, to: 9_999, slice: { content: [] } }] } : {}))).toThrow("History replay failed");
    expect(() => native.validateNativeStory(changed((node) => node.id === root.id ? { parentId: edit.id } : {}))).toThrow("History contains a cycle");
    expect(() => native.validateNativeStory({ ...archive, document: documentWith("Something else.") })).toThrow("Archive selected document does not match history");
  });

  it("exports plain text and scenarios without reading the history", async () => {
    const { stories, story, generate } = await setup();
    await generate();
    const route = await import("@/app/api/stories/[storyId]/export/route"), history = await import("@/lib/editor/history");
    const exported = (format: string) => route.GET(new NextRequest(`http://localhost/api/stories/${story.id}/export?format=${format}`), { params: Promise.resolve({ storyId: story.id }) });
    // A history row that cannot be read breaks only the full export; the edit keeps a checkpoint, so its branch still resolves.
    const edit = stories.getNodes(story.id).find((node) => node.kind === "user-edit")!, editDocument = stories.resolvedDocument(story.id, edit.id);
    globalThis.textStudioDb!.prepare("UPDATE history_nodes SET steps_json='not json',checkpoint_json=? WHERE id=?").run(JSON.stringify(editDocument), edit.id);
    const text = await exported("text");
    expect(text.status).toBe(200);
    expect(await text.text()).toBe(history.documentText(stories.resolvedDocument(story.id), { forContext: true }));
    const scenario = await exported("scenario");
    expect(scenario.status).toBe(200);
    const value = await scenario.json();
    expect(value).toMatchObject({ format: "text-studio-scenario", version: 1, story: { title: "Storage", hasGenerated: false }, document: stories.resolvedDocument(story.id) });
    expect(value).not.toHaveProperty("nodes");
    expect(value.story).not.toHaveProperty("currentNodeId");
    expect((await exported("native")).status).toBe(400);
    expect((await exported("pdf")).status).toBe(400);
  });
});

describe("history compaction", () => {
  let directory = "";
  afterEach(() => { globalThis.textStudioDb?.close(); delete globalThis.textStudioDb; delete process.env.DATABASE_URL; vi.resetModules(); if (directory) rmSync(directory, { recursive: true, force: true }); });
  it("re-saves old full-copy history as changes without changing any version", async () => {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-compact-"));
    process.env.DATABASE_URL = `file:${path.join(directory, "compact.sqlite")}`;
    const stories = await import("@/db/repositories/stories"), history = await import("@/lib/editor/history"), { textStudioSchema } = await import("@/lib/editor/schema");
    let story = stories.createStory({ title: "Old history" });
    const long = "The tide came in over the flats. ".repeat(60);
    // Saved the way older versions did: every edit replaced the whole story, and every reply stored a full copy.
    const legacyEdit = (parentId: string, document: Record<string, unknown>) => {
      const size = textStudioSchema.nodeFromJSON(stories.resolvedDocument(story.id, parentId)).content.size;
      const saved = stories.saveNode(story.id, story.revision, { parentId, kind: "user-edit", steps: [{ stepType: "replace", from: 0, to: size, slice: { content: document.content } }], documentText: "" });
      story = saved.story; return saved.nodeId;
    };
    const legacyReply = (parentId: string, document: Record<string, unknown>) => {
      const saved = stories.saveNode(story.id, story.revision, { parentId, kind: "generation", steps: [], checkpoint: document, metadata: { finishReason: "stop" }, context: { keyLoreIds: [] }, documentText: "" });
      story = saved.story; return saved.nodeId;
    };
    let tip = story.currentNodeId, text = long;
    for (let index = 0; index < 40; index++) {
      text += ` Line ${index}.`;
      tip = index % 5 === 4 ? legacyReply(tip, documentWith(text, `Reply ${index}.`)) : legacyEdit(tip, documentWith(text));
    }
    const branchPoint = tip;
    const retried = legacyReply(branchPoint, documentWith(text, "One reply.")), kept = legacyReply(branchPoint, documentWith(text, "Another reply."));
    for (let index = 0; index < 8; index++) tip = legacyEdit(index ? tip : kept, documentWith(text, "Another reply.", `After ${index}.`));
    const before = new Map(stories.getNodes(story.id).map((node) => [node.id, { document: stories.resolvedDocument(story.id, node.id), node }]));
    const result = stories.compactHistory(story.id, story.revision);
    expect(result.story.revision).toBe(story.revision + 1);
    expect(result.compacted.after).toBeLessThan(result.compacted.before / 4);
    expect(result.document).toEqual(before.get(tip)!.document);
    const after = stories.getNodes(story.id);
    expect(after).toHaveLength(before.size);
    const byId = new Map(after.map((node) => [node.id, node])), depthOf = (nodeId: string) => { let depth = 0; for (let node = byId.get(nodeId); node?.parentId; node = byId.get(node.parentId)) depth++; return depth; };
    for (const node of after) {
      const old = before.get(node.id)!;
      expect(stories.resolvedDocument(story.id, node.id)).toEqual(old.document);
      expect({ parentId: node.parentId, selectedChildId: node.selectedChildId, kind: node.kind, metadata: node.generationMetadataJson, context: node.contextSnapshotJson }).toEqual({ parentId: old.node.parentId, selectedChildId: old.node.selectedChildId, kind: old.node.kind, metadata: old.node.generationMetadataJson, context: old.node.contextSnapshotJson });
      expect(Boolean(node.checkpointJson)).toBe(depthOf(node.id) % history.CHECKPOINT_INTERVAL === 0);
      // Past the first edit, which wrote the whole opening paragraph, each node stores only its change.
      if (depthOf(node.id) > 1) expect(node.stepsJson.length).toBeLessThan(long.length);
    }
    expect(stories.resolvedDocument(story.id, retried)).toEqual(before.get(retried)!.document);
    // Running it again finds nothing left to change.
    const again = stories.compactHistory(story.id, result.story.revision);
    expect(again.compacted.after).toBe(again.compacted.before);
    expect(() => stories.compactHistory(story.id, result.story.revision)).toThrow("REVISION_CONFLICT");
  });
});

describe("token counts", () => {
  it("count the same as encoding whole strings, treating special tokens as literal text", async () => {
    const { cachedEncoding, countTokens } = await import("@/lib/ai/encodings");
    const samples = ["", "Mara opens the blue door.\n\nShe waits.", "end.\"\n/path  \n \n  next", "It's 1234567 o'clock — “quoted” …\r\n\tTabs", "日本語のテキスト 😀 ǅungla Über", "a  \n\n  b\\n\\nc", JSON.stringify([{ role: "user", content: "Line one.\nLine two." }]), "before <|endoftext|> after"];
    for (const id of ["cl100k_base", "o200k_base"] as const) {
      const encoding = cachedEncoding(id);
      for (const text of samples) for (let pass = 0; pass < 2; pass++) expect(countTokens(encoding, text)).toBe(encoding.encode(text, [], []).length);
    }
  });
});
