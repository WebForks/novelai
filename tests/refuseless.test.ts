import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateDatabase } from "@/db/schema-migrations";
import { REFUSELESS_MODEL } from "@/domain/refuseless";
import { readSseEvents } from "@/lib/ai/sse";

describe("Refuseless integration", () => {
  let database: Database.Database;
  beforeEach(() => {
    database = new Database(":memory:");
    database.pragma("foreign_keys = ON");
    migrateDatabase(database);
    vi.stubGlobal("textStudioDb", database);
  });
  afterEach(() => {
    database.close();
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  async function configure() {
    const repository = await import("@/db/repositories/ai-settings");
    const connection = repository.createConnection({ name: "Refuseless", kind: "refuseless", baseUrl: "https://api.refuseless.com/v1", apiKey: "test-key", enabled: true });
    repository.replaceModels(connection.id, connection.revision, [{ modelId: REFUSELESS_MODEL.id, label: REFUSELESS_MODEL.label, contextTokens: REFUSELESS_MODEL.contextTokens, maxOutputTokens: REFUSELESS_MODEL.maxOutputTokens, profile: {} }]);
    return { repository, connection };
  }

  it("sends off, low, high, and max as reasoning_effort without local chat template fields", async () => {
    const { repository, connection } = await configure();
    const { compileRequest, resolveModel } = await import("@/lib/ai/provider");
    for (const effort of ["off", "low", "high", "max"]) {
      repository.updateModelPreferences(connection.id, REFUSELESS_MODEL.id, { thinking: effort });
      const { model } = resolveModel({ connectionId: connection.id, modelId: REFUSELESS_MODEL.id });
      expect(model.thinking).toEqual({ kind: "effort", options: ["low", "high", "max"], canDisable: true, noneEffort: false, defaultEffort: "low" });
      expect(model.estimatedTokenCounts).toBe(true);
      const { path, body } = compileRequest({ kind: "generation", model, messages: [{ role: "user", content: "Continue." }], settings: { outputLimit: 512 } });
      expect(path).toBe("chat/completions");
      expect(body).toMatchObject({ model: REFUSELESS_MODEL.id, max_tokens: 512, stream: true, reasoning_effort: effort });
      expect(body).not.toHaveProperty("chat_template_kwargs");
    }
    repository.updateModelPreferences(connection.id, REFUSELESS_MODEL.id, { thinking: "medium" });
    expect(resolveModel({ connectionId: connection.id, modelId: REFUSELESS_MODEL.id }).model.thinkingChoice).toBeNull();
  });

  it("refreshes only the requested model and retains its output limit", async () => {
    const { connection } = await configure();
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: [
      { id: REFUSELESS_MODEL.id, context_length: 1_048_576, reasoning_efforts: ["off", "low", "high", "max"], reasoning_default: "low" },
      { id: "another-model", context_length: 8192 },
    ] }));
    vi.stubGlobal("fetch", fetchMock);
    const discovery = await import("@/app/api/ai/connections/[connectionId]/discover/route");
    const response = await discovery.POST(new Request("http://localhost/discover", { method: "POST" }), { params: Promise.resolve({ connectionId: connection.id }) });
    expect(response.status).toBe(200);
    const { models } = await response.json();
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ modelId: REFUSELESS_MODEL.id, contextTokens: 1_048_576, maxOutputTokens: 131_072, discovered: { reasoningEfforts: ["off", "low", "high", "max"], reasoningDefault: "low" } });
    expect(fetchMock).toHaveBeenCalledWith("https://api.refuseless.com/v1/models", expect.objectContaining({ headers: { Authorization: "Bearer test-key" } }));
  });

  it("streams story text into saved history and exports a portable Refuseless story", async () => {
    const { repository, connection } = await configure();
    repository.updateModelPreferences(connection.id, REFUSELESS_MODEL.id, { thinking: "off" });
    const fetchMock = vi.fn().mockResolvedValue(new Response([
      { choices: [{ delta: { reasoning_content: "Hidden reasoning" }, finish_reason: null }] },
      { choices: [{ delta: { content: "The brass compass points toward the door." }, finish_reason: null }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetchMock);
    const stories = await import("@/db/repositories/stories");
    const history = await import("@/lib/editor/history");
    let story = stories.createStory({ title: "Refuseless test" });
    story = stories.updateStory(story.id, story.revision, { connectionId: connection.id, modelId: REFUSELESS_MODEL.id, systemPrompt: "Continue the story.", generationSettings: { outputLimit: 512 } });
    const route = await import("@/app/api/stories/[storyId]/generate/route");
    const response = await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: crypto.randomUUID(), expectedRevision: story.revision, baseNodeId: story.currentNodeId }) }), { params: Promise.resolve({ storyId: story.id }) });
    const events = [];
    for await (const event of readSseEvents(response.body!)) events.push(JSON.parse(event.data));
    expect(events.at(-1)).toMatchObject({ type: "done", finishReason: "stop" });
    expect(history.documentText(stories.resolvedDocument(story.id))).toBe("The brass compass points toward the door.");
    expect(stories.getNodes(story.id).at(-1)?.kind).toBe("generation");
    expect(fetchMock).toHaveBeenCalledWith("https://api.refuseless.com/v1/chat/completions", expect.objectContaining({ method: "POST", headers: { "content-type": "application/json", Authorization: "Bearer test-key" } }));
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent).toMatchObject({ model: REFUSELESS_MODEL.id, reasoning_effort: "off", stream: true, max_tokens: 512 });
    const { buildNativeStory } = await import("@/lib/import-export/native-story");
    const archive = buildNativeStory(story.id);
    expect(archive.story.model.backendKind).toBe("refuseless");
    expect(JSON.stringify(archive)).not.toContain("test-key");
    const { importNativeStory } = await import("@/db/repositories/native-import");
    const copy = importNativeStory(archive);
    expect(copy.connectionId).toBe(connection.id);
    expect(history.documentText(stories.resolvedDocument(copy.id))).toBe("The brass compass points toward the door.");
  });
});
