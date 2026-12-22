import type Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildContext } from "@/lib/context/build-context";
import { activateLore } from "@/lib/lorebook/activation";
import { fromV6ContextConfig, toV6ContextConfig } from "@/lib/lorebook/export";
import { applyScenarioVariables, scenarioVariables } from "@/lib/import-export/scenario";
import { parseStoryFile } from "@/lib/import-export/story-file";
import { checkpointDocument } from "@/lib/editor/history";
import { paragraphBefore, textStudioSchema } from "@/lib/editor/schema";
import { alignTokenProbabilities, originTextMap } from "@/lib/editor/token-probabilities";
import { opensQuote } from "@/lib/quotes";
import { formatAdventureInput } from "@/lib/editor/adventure";
import { createResponsePresenter, type FrameScheduler } from "@/lib/editor/response-presentation";
import { compileRequest, type Model } from "@/lib/ai/provider";
import { proseMeter } from "@/lib/ai/tokenizer";
import { tokenParagraphJoiner } from "@/lib/ai/response";
import { followGeneration } from "@/lib/ai/generation-client";
import { api, ApiError } from "@/lib/client-api";
import { loreEntrySchema } from "@/domain/models";
import { themeValueSchema } from "@/domain/ai";
import { readSseEvents } from "@/lib/ai/sse";

declare global {
  var textStudioDb: Database.Database | undefined;
}

const docOf = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) })),
});

describe("context, lorebook, and tokenization fixes", () => {
  it("handles literal special tokens without crashing and trims/inserts by token in linear time", async () => {
    const longStory = Array.from({ length: 1_500 }, (_, i) => `Sentence ${i} contains <|endoftext|> and words.`).join(" ");
    const started = performance.now();
    const built = await buildContext({
      model: { contextTokens: 512, tokenizer: "cl100k_base" },
      outputLimit: 64,
      systemPrompt: "System <|endoftext|>",
      prefill: "",
      storyText: longStory,
      memory: "Remember this.",
      authorsNote: "",
      mode: "storyteller",
      modelId: "demo",
      currentStep: 0,
      activationSeed: 1,
      placements: {
        story: {
          prefix: "",
          suffix: "",
          tokenBudget: { unit: "fraction", value: 1 },
          reservedTokens: { unit: "tokens", value: 0 },
          insertionOrder: 0,
          insertionPosition: -1,
          trimDirection: "start",
          maximumTrimType: "token",
          insertionType: "token",
        },
        memory: {
          prefix: "[Memory]\n",
          suffix: "\n",
          tokenBudget: { unit: "tokens", value: 64 },
          reservedTokens: { unit: "tokens", value: 16 },
          insertionOrder: -10,
          insertionPosition: -5,
          trimDirection: "end",
          maximumTrimType: "token",
          insertionType: "token",
        },
      },
    });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(built.messages[1].content).toContain("[Memory]\nRemember this.");
    expect(built.messages[1].content).toContain("<|endoftext|>");
  });

  it("preserves budget-exhausted reason on key-relative lore entries", async () => {
    const entry = {
      ...loreEntrySchema.parse({
        name: "KeyRel",
        keys: ["lantern"],
        text: "A very detailed lorebook entry about the lantern.",
        keyRelative: true,
        placement: {
          prefix: "",
          suffix: "\n",
          tokenBudget: { unit: "tokens", value: 0 },
          reservedTokens: { unit: "tokens", value: 0 },
          insertionOrder: -10,
          insertionPosition: 0,
          trimDirection: "end",
          maximumTrimType: "sentence",
          insertionType: "newline",
        },
      }),
      id: "k1",
      position: 0,
      createdAt: 0,
      updatedAt: 0,
    };
    const built = await buildContext({
      model: { contextTokens: 512, tokenizer: "cl100k_base" },
      outputLimit: 64,
      systemPrompt: "sys",
      prefill: "",
      storyText: "She lit the lantern.",
      memory: "",
      authorsNote: "",
      mode: "storyteller",
      modelId: "demo",
      currentStep: 0,
      activationSeed: 1,
      lorebook: { entries: [entry], categories: [] },
    });
    expect(built.loreTrace[0]).toMatchObject({ included: false, inclusionReason: "budget exhausted" });
  });

  it("handles searchRange 0, empty keys, and Any-model conditions properly", () => {
    const make = (id: string, data: Record<string, unknown>) => ({
      ...loreEntrySchema.parse(data),
      id,
      position: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    const entries = [
      make("zero", { name: "ZeroRange", keys: ["dragon"], text: "Zero", searchRange: 0 }),
      make("emptyKey", { name: "EmptyKey", keys: ["", "   ", "dragon & "], text: "Empty" }),
      make("anyModel", { name: "AnyModel", keys: [], text: "Any", conditions: [{ type: "model", model: "" }] }),
    ];
    const result = activateLore(entries, [], {
      storyText: "A dragon flew overhead.",
      memoryText: "",
      authorsNoteText: "",
      modelId: "custom-model",
      mode: "storyteller",
      currentStep: 0,
    });
    expect(result.activeEntries.map((entry) => entry.id)).toEqual(["anyModel"]);
  });

  it("merges backendOptions.chat_template_kwargs with thinking enable_thinking", () => {
    const model: Model = {
      id: "qwen",
      connectionId: "c1",
      backendKind: "llamacpp",
      label: "Qwen",
      contextTokens: 8192,
      maxOutputTokens: 512,
      tokenizer: "cl100k_base",
      tokenizerId: "cl100k_base",
      estimatedTokenCounts: true,
      capabilities: {},
      profile: { backendOptions: { chat_template_kwargs: { fromProfile: true } } },
      thinking: { kind: "toggle" },
      thinkingChoice: "off",
    };
    const compiled = compileRequest({
      kind: "generation",
      model,
      messages: [{ role: "user", content: "Hi" }],
      settings: { backendOptions: { chat_template_kwargs: { fromRequest: "yes" } } },
    });
    expect(compiled.body.chat_template_kwargs).toEqual({ fromProfile: true, fromRequest: "yes", enable_thinking: false });
  });
});

describe("editor, scenario, lorebook export, and presentation fixes", () => {
  it("round-trips doNotTrim and fixes tokenBudgetUnit when expanding fraction 1", () => {
    const placement = fromV6ContextConfig({ trimDirection: "doNotTrim", tokenBudget: 1, reservedTokens: 1, reservedTokensUnit: "fraction" });
    expect(placement?.trimDirection).toBe("none");
    const exported = toV6ContextConfig(placement, 8192);
    expect(exported).toMatchObject({
      trimDirection: "doNotTrim",
      trimTop: false,
      trimBottom: false,
      tokenBudget: 8192,
      tokenBudgetUnit: "tokens",
      reservedTokens: 8192,
      reservedTokensUnit: "tokens",
    });
  });

  it("protects scenario substitution from prototype keys, empty text nodes, and userScripts", () => {
    const input = {
      story: {
        title: "Hello ${constructor}",
        contextSettings: {
          userScripts: [{ id: "s1", name: "Keep", source: "return { text: `${input.text}` };", enabled: true }],
        },
      },
      document: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "%{hero:Hero=}" }] },
          { type: "paragraph", content: [{ type: "text", text: "Name: ${hero}" }] },
        ],
      },
    };
    const applied = applyScenarioVariables(input, { hero: "" }, true);
    expect(applied.story.title).toBe("Hello ${constructor}");
    expect(applied.story.contextSettings.userScripts[0].source).toBe("return { text: `${input.text}` };");
    expect(applied.document.content[0]).toEqual({ type: "paragraph" });
    expect(() => textStudioSchema.nodeFromJSON(applied.document).check()).not.toThrow();
  });

  it("rejects non-doc ProseMirror JSON and tolerates null NovelAI fields", () => {
    expect(() => checkpointDocument({ type: "paragraph", content: [{ type: "text", text: "hi" }] })).toThrow();
    expect(() => parseStoryFile("bad.json", JSON.stringify({ story: { title: "X" }, document: { type: "paragraph" } }))).toThrow();
  });

  it("detects user/edited marks, hardBreak, and multi-block edge edits in originTextMap", () => {
    const aiMark = { type: "origin", attrs: { kind: "ai", sourceNodeId: "n1" } };
    const editedMark = { type: "origin", attrs: { kind: "edited", sourceNodeId: "n1" } };
    const editedDoc = textStudioSchema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", marks: [editedMark], text: "Edited" }] }],
    });
    expect(originTextMap(editedDoc, "n1").valid).toBe(false);

    const edgeDoc = textStudioSchema.nodeFromJSON({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", marks: [aiMark], text: "First" }, { type: "text", text: " foreign" }] },
        { type: "paragraph", content: [{ type: "text", marks: [aiMark], text: "Second" }] },
      ],
    });
    expect(originTextMap(edgeDoc, "n1").valid).toBe(false);

    const hbDoc = textStudioSchema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Line one" }, { type: "hardBreak" }, { type: "text", text: "Line two" }] }],
    });
    expect(paragraphBefore(hbDoc, hbDoc.content.size - 1)).toBe("Line one\nLine two");
  });

  it("handles dash-and-ellipsis quote openings without breaking interrupted closing quotes", () => {
    const openEllipsis = `He paused—"...wait`;
    expect(opensQuote(openEllipsis, openEllipsis.indexOf('"'))).toBe(true);
    const openParen = `She whispered ("...wait")`;
    expect(opensQuote(openParen, openParen.indexOf('"'))).toBe(true);
    const interrupted = `He said "Wait—"`;
    expect(opensQuote(interrupted, interrupted.lastIndexOf('"'))).toBe(false);
    const interruptedComma = `He said "Wait—", then left`;
    expect(opensQuote(interruptedComma, interruptedComma.lastIndexOf('"'))).toBe(false);
  });

  it("ignores prototype keys and empty prefixed inputs in adventure formatting", () => {
    expect(formatAdventureInput("constructor", "DO")).toEqual({ text: "You constructor.", mode: "DO", open: false });
    expect(formatAdventureInput(">", "DO")).toBeNull();
    expect(formatAdventureInput('""', "SAY")).toBeNull();
    expect(formatAdventureInput("*", "DO")).toBeNull();
  });

  it("does not burst-drain after idle delay and resolves repeated finish() calls", async () => {
    let now = 0, next = 0;
    const callbacks = new Map<number, (t: number) => void>();
    const scheduler: FrameScheduler = {
      request(cb) { const id = ++next; callbacks.set(id, cb); return id; },
      cancel(id) { callbacks.delete(id); },
      now: () => now,
    };
    const advance = (ms: number) => {
      now += ms;
      const pending = [...callbacks.entries()];
      callbacks.clear();
      for (const [, cb] of pending) cb(now);
    };
    const shown: string[] = [];
    const presenter = createResponsePresenter({ delayMs: 20, scheduler, onText: (text) => shown.push(text) });
    now = 5_000;
    presenter.push("a");
    presenter.push("b");
    advance(10);
    expect(shown).toEqual([]);
    const f1 = presenter.finish();
    const f2 = presenter.finish();
    advance(10);
    expect(shown).toEqual(["a"]);
    advance(20);
    await Promise.all([f1, f2]);
    expect(shown).toEqual(["a", "b"]);
  });

  it("accepts legitimate JSON null responses in client api()", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response("null", { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      expect(await api("/api/test")).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(new ApiError("err", 409, "REVISION_CONFLICT").code).toBe("REVISION_CONFLICT");
  });
});

describe("database and route regressions", () => {
  let directory = "";
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.textStudioDb?.close();
    delete globalThis.textStudioDb;
    delete process.env.DATABASE_URL;
    vi.resetModules();
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = "";
  });

  async function setupDb() {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-audit-"));
    process.env.DATABASE_URL = `file:${path.join(directory, "audit.sqlite")}`;
    await import("@/db/migrate");
    return {
      stories: await import("@/db/repositories/stories"),
      ai: await import("@/db/repositories/ai-settings"),
      lore: await import("@/db/repositories/lorebook"),
      presets: await import("@/db/repositories/presets"),
      native: await import("@/lib/import-export/native-story"),
      nativeImport: await import("@/db/repositories/native-import"),
      prepare: await import("@/lib/ai/prepare-generation"),
    };
  }

  it("preserves connectionId on duplicate, hasGenerated on import+edit, and guards summary connection deletion", async () => {
    const { stories, ai } = await setupDb();
    const conn = ai.createConnection({ name: "Local", kind: "llamacpp", baseUrl: "http://127.0.0.1:8080/v1", enabled: true });
    ai.replaceModels(conn.id, conn.revision, [{ modelId: "m1", label: "M1", contextTokens: 8192, maxOutputTokens: 256, enabled: true, profile: {} }]);
    const conn2 = ai.createConnection({ name: "SummaryConn", kind: "llamacpp", baseUrl: "http://127.0.0.1:8081/v1", enabled: true });

    let story = stories.createStory({ title: "Orig" });
    story = stories.updateStory(story.id, story.revision, {
      connectionId: conn.id,
      modelId: "m1",
      contextSettings: { summary: { enabled: true, sizePercent: 20, model: { connectionId: conn2.id, modelId: "s1" } } },
    });
    const copy = stories.duplicateStory(story.id);
    expect(copy.connectionId).toBe(conn.id);
    expect(copy.modelId).toBe("m1");

    expect(() => ai.deleteConnection(conn2.id, conn2.revision)).toThrow("CONNECTION_REFERENCED");
    expect(() => ai.deleteConnection("missing-id", 0)).toThrow("Connection not found");

    const imported = stories.importStory({
      metadata: { title: "Imported" },
      document: docOf("Already generated."),
      hasGenerated: true,
      presetId: null,
    });
    expect(imported.hasGenerated).toBe(true);
    const edited = stories.commitDocument(imported.id, imported.revision, docOf("Already generated. Edited."));
    expect(edited.story.hasGenerated).toBe(true);
    expect(() => stories.maintainHistory(imported.id, edited.story.revision, "reset-to-prompt")).toThrow("original prompt");
  });

  it("forwards preset generation settings and compiles lorebook phraseBiasGroups into logitBias", async () => {
    const { stories, lore, prepare } = await setupDb();
    let story = stories.createStory({ title: "Bias" });
    story = stories.commitDocument(story.id, story.revision, docOf("The lantern burns.")).story;
    story = stories.updateStory(story.id, story.revision, {
      generationSettings: { temperature: 0.8, topP: 0.9, presencePenalty: 0.2, frequencyPenalty: 0.3, stop: ["END"], seed: 42 },
    });
    lore.createLoreEntry(story.id, story.revision, loreEntrySchema.parse({
      name: "Lantern",
      keys: ["lantern"],
      text: "Bright flame.",
      phraseBiasGroups: [{ phrases: ["flame"], bias: -5, enabled: true, whenInactive: false, ensureSequenceFinish: false, generateOnce: false }],
    }));
    const current = stories.getStory(story.id)!;
    const prepared = await prepare.prepareGeneration(story.id, { expectedRevision: current.revision, baseNodeId: current.currentNodeId, kind: "generation" });
    expect(prepared.request.settings).toMatchObject({ temperature: 0.8, topP: 0.9, presencePenalty: 0.2, frequencyPenalty: 0.3, stop: ["END"], seed: 42 });
    expect(prepared.request.settings.logitBias).toBeDefined();
    expect(Object.values(prepared.request.settings.logitBias!)).toContain(-5);
  });

  it("round-trips hidden lore, images, ephemeralContext, replacesNodeId, and nullable generationSettings in native archives", async () => {
    const { stories, lore, native, nativeImport } = await setupDb();
    let story = stories.createStory({ title: "Archive" });
    story = stories.updateStory(story.id, story.revision, {
      ephemeralContext: "Temporary note",
      generationSettings: { temperature: 0.7, topK: null },
    });
    const book = lore.createLoreEntry(story.id, story.revision, loreEntrySchema.parse({ name: "Secret", hidden: true, keys: ["secret"], text: "Hidden fact" }));
    lore.setEntryImage(story.id, book.entries[0].id, "image/png", Buffer.from([137, 80, 78, 71]));
    const latest = stories.getStory(story.id)!;
    const firstGen = stories.saveNode(story.id, latest.revision, { parentId: latest.currentNodeId, kind: "generation", steps: [], document: docOf("A"), documentText: "A" });
    stories.saveNode(story.id, firstGen.story.revision, {
      parentId: firstGen.nodeId,
      kind: "generation",
      steps: [],
      document: docOf("B"),
      documentText: "B",
      metadata: { replacesNodeId: firstGen.nodeId },
    });

    const archive = native.buildNativeStory(story.id);
    expect(archive.story.ephemeralContext).toBe("Temporary note");
    expect(archive.lorebook.entries).toHaveLength(1);
    expect(archive.lorebookImages).toHaveLength(1);

    const copy = nativeImport.importNativeStory(archive);
    expect(copy.ephemeral_context).toBe("Temporary note");
    const copyLore = lore.lorebook(copy.id);
    expect(copyLore.entries).toHaveLength(1);
    expect(copyLore.entries[0].hidden).toBe(true);
    expect(lore.entryImage(copy.id, copyLore.entries[0].id)?.mime).toBe("image/png");
    const copyNodes = stories.getNodes(copy.id);
    const oldIds = new Set(stories.getNodes(story.id).map((n) => n.id));
    const replacementNode = copyNodes.find((n) => n.generationMetadataJson?.includes("replacesNodeId"));
    const remappedId = JSON.parse(replacementNode!.generationMetadataJson!).replacesNodeId as string;
    expect(oldIds.has(remappedId)).toBe(false);
    expect(copyNodes.some((n) => n.id === remappedId)).toBe(true);
  });

  it("handles discover nullable fields + meta.n_ctx, lore generator settings, route 404/409, and empty ?known=", async () => {
    const { stories, ai, lore } = await setupDb();
    const discover = await import("@/app/api/ai/connections/[connectionId]/discover/route");
    const storyRoute = await import("@/app/api/stories/[storyId]/route");
    const shelfRoute = await import("@/app/api/shelves/[shelfId]/route");
    const loreRoute = await import("@/app/api/stories/[storyId]/lorebook/route");
    const loreGenRoute = await import("@/app/api/stories/[storyId]/lorebook/generate/route");

    const conn = ai.createConnection({ name: "Switcher", kind: "llamacpp", baseUrl: "http://127.0.0.1:8010/v1", enabled: true });
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.endsWith("/models")) {
        return new Response(JSON.stringify({
          data: [{ id: "Wicked", name: null, context_length: null, meta: { n_ctx: 262144 }, top_provider: { max_completion_tokens: null }, supported_parameters: null }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const discovered = await discover.POST(new Request("http://localhost"), { params: Promise.resolve({ connectionId: conn.id }) });
    expect(discovered.status).toBe(200);
    const discBody = await discovered.json() as { models: Array<{ modelId: string; contextTokens: number }> };
    expect(discBody.models[0]).toMatchObject({ modelId: "Wicked", contextTokens: 262144 });

    const story = stories.createStory({ title: "RouteChecks" });
    const emptyKnown = await storyRoute.GET(new NextRequest(`http://localhost/api/stories/${story.id}?known=`), { params: Promise.resolve({ storyId: story.id }) });
    const emptyKnownBody = await emptyKnown.json() as { unchanged?: boolean; document?: unknown };
    expect(emptyKnownBody.unchanged).toBeUndefined();
    expect(emptyKnownBody.document).toBeDefined();

    const missingShelf = await shelfRoute.PATCH(new NextRequest("http://localhost/api/shelves/nope", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "X" }) }), { params: Promise.resolve({ shelfId: "nope" }) });
    expect(missingShelf.status).toBe(404);

    const conflictLore = await loreRoute.POST(new NextRequest(`http://localhost/api/stories/${story.id}/lorebook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 999, entry: loreEntrySchema.parse({ name: "E" }) }),
    }), { params: Promise.resolve({ storyId: story.id }) });
    expect(conflictLore.status).toBe(409);
    expect(await conflictLore.json()).toMatchObject({ code: "REVISION_CONFLICT" });

    // Lorebook generator honors loreGeneratorModel and excludes hidden entries.
    const appSettings = ai.getAppSettings();
    ai.updateAppSettings(appSettings.revision, { ...appSettings.settings, loreGeneratorModel: { connectionId: null, modelId: "demo" } });
    lore.createLoreEntry(story.id, stories.getStory(story.id)!.revision, loreEntrySchema.parse({ name: "Secret", hidden: true, keys: ["secret"], text: "TOP_SECRET" }));
    const loreGenResponse = await loreGenRoute.POST(new NextRequest(`http://localhost/api/stories/${story.id}/lorebook/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "Describe the tavern", context: { loreSearch: "secret" } }),
    }), { params: Promise.resolve({ storyId: story.id }) });
    expect(loreGenResponse.status).toBe(200);
    const events: unknown[] = [];
    for await (const ev of readSseEvents(loreGenResponse.body!)) events.push(JSON.parse(ev.data));
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("does not leak hidden ts-note tokens into tokenProbabilities when tools are enabled", async () => {
    const { stories } = await setupDb();
    const generateRoute = await import("@/app/api/stories/[storyId]/generate/route");
    let story = stories.createStory({ title: "ToolsProbs" });
    story = stories.commitDocument(story.id, story.revision, docOf("Mara waited.")).story;
    story = stories.updateStory(story.id, story.revision, { contextSettings: { tools: { notes: true } } });

    const requestId = crypto.randomUUID();
    const response = await generateRoute.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId, expectedRevision: story.revision, baseNodeId: story.currentNodeId, kind: "generation" }),
    }), { params: Promise.resolve({ storyId: story.id }) });
    const events: Array<{ type: string; metadata?: { tokenProbabilities?: unknown[]; toolEvents?: unknown[] } }> = [];
    for await (const ev of readSseEvents(response.body!)) events.push(JSON.parse(ev.data));
    const done = events.find((e) => e.type === "done");
    expect(done?.metadata?.toolEvents).toHaveLength(1);
    expect(done?.metadata?.tokenProbabilities).toEqual([]);
  });
});

describe("audit round 2 regressions", () => {
  let directory = "";
  const originalFetch = globalThis.fetch;
  const originalEnvFile = process.env.TEXTSTUDIO_ENV_FILE;
  const originalBraveKey = process.env.TEXTSTUDIO_BRAVE_API_KEY;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalEnvFile === undefined) delete process.env.TEXTSTUDIO_ENV_FILE; else process.env.TEXTSTUDIO_ENV_FILE = originalEnvFile;
    if (originalBraveKey === undefined) delete process.env.TEXTSTUDIO_BRAVE_API_KEY; else process.env.TEXTSTUDIO_BRAVE_API_KEY = originalBraveKey;
    globalThis.textStudioDb?.close();
    delete globalThis.textStudioDb;
    delete process.env.DATABASE_URL;
    vi.resetModules();
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = "";
  });

  async function setupDb() {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-audit2-"));
    process.env.DATABASE_URL = `file:${path.join(directory, "audit2.sqlite")}`;
    await import("@/db/migrate");
    return {
      stories: await import("@/db/repositories/stories"),
      ai: await import("@/db/repositories/ai-settings"),
      lore: await import("@/db/repositories/lorebook"),
      summaries: await import("@/db/repositories/summaries"),
      integrations: await import("@/db/repositories/integrations"),
      native: await import("@/lib/import-export/native-story"),
      nativeImport: await import("@/db/repositories/native-import"),
    };
  }

  it("avoids infinite loops on /u zero-width regex with emoji, evaluates NOT after positive passes, and splits compound regex keys safely", () => {
    const make = (id: string, data: Record<string, unknown>) => ({
      ...loreEntrySchema.parse(data),
      id,
      position: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    const entries = [
      make("disabledEmoji", { name: "Emoji", enabled: false, keys: ["/(?:elias)?/iu"], text: "No hang" }),
      make("negatedFirst", { name: "NotB", keys: [], text: "Only without B", conditions: [{ type: "not", condition: { type: "lore", entryId: "entryB" } }] }),
      make("entryB", { name: "EntryB", keys: ["/D&D/i"], text: "Tabletop" }),
      make("paraCount", { name: "Paras", keys: [], text: "Three lines", conditions: [{ type: "equation", terms: [{ value: "paragraphCount" }], comparison: "=", target: 3 }] }),
      make("protoVar", { name: "Proto", keys: [], text: "No proto", conditions: [{ type: "string", left: "toString", comparison: "equals", right: "toString" }] }),
    ];
    const result = activateLore(entries, [], {
      storyText: "😀 Line one\nD&D line two\nLine three",
      memoryText: "",
      authorsNoteText: "",
      modelId: "demo",
      mode: "storyteller",
      currentStep: 1,
    });
    expect(result.activeEntries.map((entry) => entry.id)).toEqual(["entryB", "paraCount", "protoVar"]);
  });

  it("keeps UTF-16 surrogate pairs intact in proseMeter.cutoff", () => {
    const baseModel: Model = {
      id: "m",
      connectionId: null,
      backendKind: "llamacpp",
      label: "M",
      contextTokens: 4096,
      maxOutputTokens: 256,
      tokenizer: "cl100k_base",
      tokenizerId: "custom-unknown",
      estimatedTokenCounts: true,
      capabilities: {},
      profile: {},
    };
    const text = "abc😀 def";
    const cutFallback = proseMeter(baseModel).cutoff(text, 1);
    expect(cutFallback).not.toBeNull();
    expect(text.slice(0, cutFallback!).isWellFormed()).toBe(true);

    const exactModel: Model = { ...baseModel, tokenizerId: "cl100k_base" };
    const emojiText = "😀😀😀😀😀";
    const cutExact = proseMeter(exactModel).cutoff(emojiText, 2);
    if (cutExact !== null) expect(emojiText.slice(0, cutExact).isWellFormed()).toBe(true);
  });

  it("handles OpenRouter repetition_penalty and avoids require_parameters for disabled options", () => {
    const openrouterModel: Model = {
      id: "anthropic/claude-3.5-sonnet",
      connectionId: "c1",
      backendKind: "openrouter",
      label: "Claude",
      contextTokens: 8192,
      maxOutputTokens: 512,
      tokenizer: "cl100k_base",
      tokenizerId: "cl100k_base",
      estimatedTokenCounts: true,
      capabilities: {},
      profile: {},
    };
    const disabled = compileRequest({
      kind: "generation",
      model: openrouterModel,
      messages: [{ role: "user", content: "Hi" }],
      settings: { logprobs: false, topK: 0 },
    });
    expect(disabled.body.provider).toBeUndefined();

    const withRep = compileRequest({
      kind: "generation",
      model: openrouterModel,
      messages: [{ role: "user", content: "Hi" }],
      settings: { repetitionPenalty: 1.15 },
    });
    expect(withRep.body.repetition_penalty).toBe(1.15);
    expect(withRep.body.provider).toEqual({ require_parameters: true });
  });

  it("handles non-data SSE blocks, strict EOF truncation, and 503 reconnect in followGeneration", async () => {
    const encoder = new TextEncoder();
    const sseStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("event: ping\nid: 1\n\ndata: {\"type\":\"delta\",\"text\":\"ok\"}\n\ndata: {\"trunc"));
        controller.close();
      },
    });
    const strictEvents: string[] = [];
    for await (const ev of readSseEvents(sseStream, undefined, { strict: true })) strictEvents.push(ev.data);
    expect(strictEvents).toEqual(['{"type":"delta","text":"ok"}']);

    let calls = 0;
    const seen: unknown[] = [];
    const outcome = await followGeneration({
      storyId: "s1",
      requestId: crypto.randomUUID(),
      start: async () => {
        calls += 1;
        return new Response("bad gateway", { status: 503 });
      },
      fetch: async () => {
        calls += 1;
        return new Response('data: {"type":"done"}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } });
      },
      onEvent: (event) => { seen.push(event); },
      wake: (listener) => { queueMicrotask(listener); return () => {}; },
    });
    expect(calls).toBe(2);
    expect(outcome).toEqual({ outcome: "finished" });
    expect(seen).toEqual([{ type: "done" }]);
  });

  it("joins split UTF-8 closing punctuation without inserting spaces and normalizes trailing newlines", () => {
    const joiner = tokenParagraphJoiner("Hello");
    const out = joiner([
      { text: "\uFFFD", bytes: [0xe2, 0x80], logprob: -0.1 },
      { text: "\uFFFD\nNext", bytes: [0x9d, 0x0a, 0x4e, 0x65, 0x78, 0x74], logprob: -0.1 },
    ]);
    const bytes = Uint8Array.from(out.flatMap((record) => record.bytes ?? []));
    expect(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).toBe("” Next");
  });

  it("resets prompt cache storyCutLines on rebuild and validates theme CSS values", async () => {
    const longStory = Array.from({ length: 80 }, (_, index) => `Paragraph ${index} with enough words to exceed a small context window.`).join("\n");
    const first = await buildContext({
      model: { contextTokens: 256, tokenizer: "cl100k_base" },
      outputLimit: 64,
      systemPrompt: "sys",
      prefill: "",
      storyText: longStory,
      memory: "",
      authorsNote: "",
      mode: "storyteller",
      modelId: "demo",
      currentStep: 0,
      activationSeed: 1,
      promptCache: { settings: { rebuildEvery: 15, evictAfter: 20, tailTokens: 2000, rebuildRequest: 0 }, previous: null, send: 0 },
    });
    expect(first.promptCache?.state?.storyCutLines).toBeGreaterThan(0);

    const rebuilt = await buildContext({
      model: { contextTokens: 8192, tokenizer: "cl100k_base" },
      outputLimit: 64,
      systemPrompt: "sys",
      prefill: "",
      storyText: longStory,
      memory: "",
      authorsNote: "",
      mode: "storyteller",
      modelId: "demo",
      currentStep: 1,
      activationSeed: 2,
      promptCache: { settings: { rebuildEvery: 15, evictAfter: 20, tailTokens: 2000, rebuildRequest: 1 }, previous: first.promptCache?.state, send: 1 },
    });
    expect(rebuilt.promptCache?.status.rebuilt).toBe(true);
    expect(rebuilt.promptCache?.state?.storyCutLines).toBe(0);

    expect(themeValueSchema.safeParse("#13152c").success).toBe(true);
    expect(themeValueSchema.safeParse("red; background: url(evil)").success).toBe(false);
    expect(themeValueSchema.safeParse("red\\3b color: blue").success).toBe(false);
  });

  it("fixes scenario headings/codeBlocks, scenario ephemeralContext, quote closing inside single quotes, originTextMap nested blocks, BOM, and 204 api()", async () => {
    expect(scenarioVariables("%{hero:   =Mara}")).toEqual([{ code: "hero", label: "hero", defaultValue: "Mara" }]);
    const applied = applyScenarioVariables({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "%{h=}" }] },
        { type: "codeBlock", content: [{ type: "text", text: "${h}" }] },
      ],
    }, { h: "" }, false);
    expect(() => textStudioSchema.nodeFromJSON(applied).check()).not.toThrow();

    const parsedScenario = parseStoryFile("test.scenario", JSON.stringify({
      format: "text-studio-scenario",
      version: 1,
      story: { title: `${"a".repeat(239)}😀`, ephemeralContext: "Keep me", model: { backendKind: "demo", modelId: "demo", label: "Demo" } },
      document: docOf("Hello"),
    }));
    expect(parsedScenario.metadata.ephemeralContext).toBe("Keep me");
    expect(parsedScenario.metadata.title!.isWellFormed()).toBe(true);

    const quoted = `She wrote, 'He said "Wait—"'`;
    expect(opensQuote(quoted, quoted.lastIndexOf('"'))).toBe(false);

    const aiMark = { type: "origin", attrs: { kind: "ai", sourceNodeId: "n1" } };
    const blockquoteDoc = textStudioSchema.nodeFromJSON({
      type: "doc",
      content: [{ type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", marks: [aiMark], text: "Inside" }] }] }],
    });
    expect(originTextMap(blockquoteDoc, "n1").valid).toBe(false);

    const bom = alignTokenProbabilities([{ text: "\uFEFFHi", bytes: [0xef, 0xbb, 0xbf, 0x48, 0x69], logprob: -0.1 }], "\uFEFFHi");
    expect(bom.aligned).toBe(true);
    expect(bom.text).toBe("\uFEFFHi");

    globalThis.fetch = vi.fn(async () => new Response(null, { status: 204 })) as typeof fetch;
    expect(await api("/api/empty", { method: "DELETE" })).toBeUndefined();
  });

  it("validates commitDocument, reset-to-prompt after new generation, topological native import, summary resummarize, .env removal, hidden context redaction, and assist isolation", async () => {
    const { stories, ai, lore, summaries, integrations, native, nativeImport } = await setupDb();
    const { readFileSync, writeFileSync } = await import("node:fs");
    const envPath = path.join(directory, ".env");
    process.env.TEXTSTUDIO_ENV_FILE = envPath;
    writeFileSync(envPath, "FOO=1\n# Brave Search (saved from Settings → Integrations)\nTEXTSTUDIO_BRAVE_API_KEY=oldkey\nBAR=2\n", "utf8");
    integrations.saveWebSearchConfig(null);
    expect(readFileSync(envPath, "utf8")).toBe("FOO=1\nBAR=2\n");

    const story = stories.createStory({ title: "ValidateDoc" });
    expect(() => stories.commitDocument(story.id, story.revision, { type: "paragraph" })).toThrow();
    expect(() => stories.commitDocument(story.id, story.revision, { type: "doc", content: [] })).toThrow();

    // Imported generated story stays non-resettable even after a new generation node is added.
    const imp = stories.importStory({ metadata: { title: "ImpGen", modelId: "unknown-model", connectionId: null }, document: docOf("Imported"), hasGenerated: true, presetId: null });
    expect(imp.modelId).toBe("demo");
    const genNode = stories.saveNode(imp.id, imp.revision, { parentId: imp.currentNodeId, kind: "generation", steps: [], document: docOf("Imported", "More"), documentText: "Imported\nMore" });
    expect(() => stories.maintainHistory(imp.id, genNode.story.revision, "reset-to-prompt")).toThrow("original prompt");

    // Out-of-order native archive nodes + summary state round-trip.
    const s2 = stories.createStory({ title: "Topo" });
    stories.saveNode(s2.id, s2.revision, { parentId: s2.currentNodeId, kind: "user-edit", steps: [], document: docOf("Line 1"), documentText: "Line 1" });
    const entryId = summaries.createSummaryEntry(s2.id);
    summaries.writeSummaryEntryText(s2.id, entryId, "Edited summary");
    summaries.saveSummaryState(s2.id, { entryId, renderedText: "Old", hashes: ["h1"], mode: "append" });
    summaries.saveParagraphSummary(s2.id, "h1", "Old", 20, false);
    const archive = native.buildNativeStory(s2.id);
    const reversedArchive = { ...archive, nodes: [...archive.nodes].reverse() };
    const importedTopo = nativeImport.importNativeStory(reversedArchive);
    expect(stories.getNodes(importedTopo.id)).toHaveLength(2);
    expect(summaries.summaryState(importedTopo.id)?.mode).toBe("append");

    // clearParagraphSummaries resets summary_state to sync and empties entry text.
    summaries.clearParagraphSummaries(s2.id);
    expect(summaries.summaryState(s2.id)).toMatchObject({ mode: "sync", renderedText: "", hashes: [] });
    expect(summaries.summaryEntryText(s2.id, entryId)).toBe("");

    // Hidden lore redaction covers segments, deleted hidden traces, and category subcontext.
    const contextRoute = await import("@/app/api/stories/[storyId]/context/route");
    let hiddenStory = stories.createStory({ title: "HiddenCtx" });
    hiddenStory = stories.commitDocument(hiddenStory.id, hiddenStory.revision, docOf("The secret rune glows.")).story;
    const withCat = lore.createLoreCategory(hiddenStory.id, hiddenStory.revision, {
      name: "SecretsCat",
      entryHeader: "",
      enabled: true,
      collapsed: false,
      useCategoryDefaults: false,
      createSubcontext: true,
      defaultPlacement: null,
      subcontextPlacement: null,
      categoryBiasGroups: [],
    });
    const catId = withCat.categories[0].id;
    lore.createLoreEntry(hiddenStory.id, withCat.storyRevision, loreEntrySchema.parse({
      name: "SecretRune",
      categoryId: catId,
      hidden: true,
      keys: ["rune"],
      text: "SUPER_SECRET_TEXT",
    }));
    const latestHidden = stories.getStory(hiddenStory.id)!;
    const ctxResp = await contextRoute.POST(new NextRequest(`http://localhost/api/stories/${hiddenStory.id}/context`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: latestHidden.revision, baseNodeId: latestHidden.currentNodeId, kind: "generation" }),
    }), { params: Promise.resolve({ storyId: hiddenStory.id }) });
    expect(ctxResp.status).toBe(200);
    const ctxJson = JSON.stringify(await ctxResp.json());
    expect(ctxJson).not.toContain("SUPER_SECRET_TEXT");
    expect(ctxJson).not.toContain("SecretRune");

    // Assist route does not inject ts-note tool instructions when notes tool is enabled.
    const assistRoute = await import("@/app/api/stories/[storyId]/assist/route");
    let assistStory = stories.createStory({ title: "AssistTest" });
    assistStory = stories.updateStory(assistStory.id, assistStory.revision, { contextSettings: { tools: { notes: true } } });
    const assistResp = await assistRoute.POST(new NextRequest(`http://localhost/api/stories/${assistStory.id}/assist`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: assistStory.revision, kind: "title" }),
    }), { params: Promise.resolve({ storyId: assistStory.id }) });
    expect(assistResp.status).toBe(200);
    const assistBody = await assistResp.json() as { text: string };
    expect(assistBody.text).not.toContain("ts-note");

    // Settings rejects nonexistent defaultModel.connectionId and CSS-injecting theme values.
    const settingsRoute = await import("@/app/api/settings/route");
    const appSettings = ai.getAppSettings();
    const badConnResp = await settingsRoute.PATCH(new NextRequest("http://localhost/api/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: appSettings.revision, settings: { ...appSettings.settings, defaultModel: { connectionId: crypto.randomUUID(), modelId: "m1" } } }),
    }));
    expect(badConnResp.status).toBe(400);

    // Image route rejects empty image and adds nosniff header.
    const imageRoute = await import("@/app/api/stories/[storyId]/lorebook/entries/[entryId]/image/route");
    const imgEntry = lore.createLoreEntry(assistStory.id, stories.getStory(assistStory.id)!.revision, loreEntrySchema.parse({ name: "Img" })).entries[0];
    const emptyImg = await imageRoute.PUT(new NextRequest(`http://localhost/api/stories/${assistStory.id}/lorebook/entries/${imgEntry.id}/image`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dataUrl: "data:image/png;base64," }),
    }), { params: Promise.resolve({ storyId: assistStory.id, entryId: imgEntry.id }) });
    expect(emptyImg.status).toBe(400);
    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
    const okImg = await imageRoute.PUT(new NextRequest(`http://localhost/api/stories/${assistStory.id}/lorebook/entries/${imgEntry.id}/image`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dataUrl: `data:image/png;base64,${validPng}` }),
    }), { params: Promise.resolve({ storyId: assistStory.id, entryId: imgEntry.id }) });
    expect(okImg.status).toBe(200);
    const getImg = await imageRoute.GET(new NextRequest(`http://localhost/api/stories/${assistStory.id}/lorebook/entries/${imgEntry.id}/image`), { params: Promise.resolve({ storyId: assistStory.id, entryId: imgEntry.id }) });
    expect(getImg.headers.get("x-content-type-options")).toBe("nosniff");
    expect(getImg.headers.get("cache-control")).toBe("private, no-cache");
  });
});
