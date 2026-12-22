import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getEncoding } from "js-tiktoken";
import { loreEntrySchema } from "@/domain/models";

const imageBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=", "base64");
let directory = "";
let database: Database.Database | undefined;

// A backend that counts text parts with cl100k and charges a fixed cost per image, like llama.cpp's media-token count.
function countingFetch(imageTokens: number) {
  const encoding = getEncoding("cl100k_base");
  return vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string | Array<{ type: string; text?: string }> }> };
    let tokens = 0;
    for (const message of body.messages) for (const part of typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content) tokens += part.type === "image_url" ? imageTokens : encoding.encode(part.text ?? "").length;
    return Response.json({ input_tokens: tokens });
  });
}

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "text-studio-vision-"));
  vi.stubEnv("DATABASE_URL", `file:${path.join(directory, "vision.sqlite")}`);
  vi.stubEnv("TEXTSTUDIO_AI_PROVIDER", "local");
  vi.stubEnv("TEXTSTUDIO_AI_BASE_URL", "http://backend.test:8080/v1");
  vi.stubEnv("TEXTSTUDIO_AI_MODELS_JSON", JSON.stringify([{ id: "vision", contextTokens: 4096, maxOutputTokens: 64, capabilities: { vision: true } }, { id: "text", contextTokens: 4096, maxOutputTokens: 64 }]));
  for (const key of ["TEXTSTUDIO_NANOGPT_MODELS_JSON", "TEXTSTUDIO_NANOGPT_API_KEY", "TEXTSTUDIO_OPENROUTER_MODELS_JSON", "TEXTSTUDIO_OPENROUTER_API_KEY"]) vi.stubEnv(key, "");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ input_tokens: 100 })));
});
afterEach(() => {
  database?.close();
  delete globalThis.textStudioDb;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
  rmSync(directory, { recursive: true, force: true });
});

async function setup() {
  // Database repositories must load after each test installs its isolated DATABASE_URL.
  const stories = await import("@/db/repositories/stories");
  const lore = await import("@/db/repositories/lorebook");
  const { prepareGeneration } = await import("@/lib/ai/prepare-generation");
  database = (await import("@/db/client")).db;
  let story = stories.createStory({ title: "Vision references" });
  story = stories.updateStory(story.id, story.revision, { systemPrompt: "Continue the scene." });
  story = stories.commitDocument(story.id, story.revision, { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Examine the signal." }] }] }).story;
  function addEntry(name: string, input: Record<string, unknown> = {}) {
    const current = stories.getStory(story.id)!;
    const result = lore.createLoreEntry(story.id, current.revision, loreEntrySchema.parse({ name, text: `${name} reference.`, keys: ["signal"], ...input }));
    const entry = result.entries.find((item) => item.name === name)!;
    lore.setEntryImage(story.id, entry.id, "image/png", imageBytes);
    return entry;
  }
  async function prepare(requestId?: string, action: Record<string, unknown> = {}) {
    const current = stories.getStory(story.id)!;
    return prepareGeneration(story.id, { expectedRevision: current.revision, baseNodeId: current.currentNodeId, kind: "generation", requestId, ...action });
  }
  return { story, stories, lore, addEntry, prepare };
}

describe("activated lorebook image references", () => {
  it("attaches only images whose entries are enabled, activated, and included in context", async () => {
    const { addEntry, prepare } = await setup();
    const active = addEntry("Signal");
    addEntry("Dormant", { keys: ["missing"] });
    addEntry("Disabled", { enabled: false });
    addEntry("Out of budget", { placement: { prefix: "", suffix: "", tokenBudget: { unit: "tokens", value: 0 }, reservedTokens: { unit: "tokens", value: 0 }, insertionOrder: 500, insertionPosition: -1, trimDirection: "none", maximumTrimType: "token", insertionType: "newline" } });
    const prepared = await prepare();
    const images = prepared.request.messages.flatMap((message) => message.images ?? []);
    expect(images).toEqual([{ name: "Signal", url: `data:image/png;base64,${imageBytes.toString("base64")}`, offset: expect.any(Number) }]);
    expect(prepared.request.messages[1].content.slice(0, images[0].offset)).toMatch(/Signal reference\.$/);
    expect(prepared.context.loreImages?.map((image) => ({ entryId: image.entryId, sent: image.sent }))).toEqual([{ entryId: active.id, sent: true }]);
    expect(prepared.context.loreTrace.find((entry) => entry.name === "Out of budget")).toMatchObject({ active: true, included: false });
  });

  it("keeps text-only models usable without pretending the reference image was sent", async () => {
    const { story, stories, addEntry, prepare } = await setup();
    addEntry("Signal");
    const current = stories.getStory(story.id)!;
    stories.updateStory(story.id, current.revision, { modelId: "text" });
    const prepared = await prepare();
    expect(prepared.request.messages.some((message) => message.images?.length)).toBe(false);
    expect(prepared.context.messages[1].content).toContain("Signal reference.");
    expect(prepared.context.loreImages).toMatchObject([{ sent: false }]);
  });

  it("invalidates a prepared request when image bytes change without a story revision or timestamp change", async () => {
    const { story, stories, lore, addEntry, prepare } = await setup();
    vi.spyOn(Date, "now").mockReturnValue(123456789);
    const entry = addEntry("Private image identity", { hidden: true });
    const requestId = crypto.randomUUID();
    const first = await prepare(requestId);
    const revision = stories.getStory(story.id)!.revision;
    lore.setEntryImage(story.id, entry.id, "image/png", Buffer.concat([imageBytes, Buffer.from([1])]));
    const second = await prepare(requestId);
    expect(stories.getStory(story.id)!.revision).toBe(revision);
    expect(second.context.loreImages?.[0].updatedAt).toBe(first.context.loreImages?.[0].updatedAt);
    expect(second.preparedHash).not.toBe(first.preparedHash);
    expect(JSON.stringify(second.context)).not.toContain(imageBytes.toString("base64"));
    expect(JSON.stringify(second.context.loreImages)).not.toContain("Private image identity");
    expect(second.request.messages.flatMap((message) => message.images ?? [])[0].name).toBe("Private image identity");
  });

  it("enforces the backend's full media-token count before generation", async () => {
    const { addEntry, prepare } = await setup();
    addEntry("Signal");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ input_tokens: 4090 })));
    await expect(prepare()).rejects.toThrow("CONTEXT_LIMIT_EXCEEDED");
  });

  it("places each image right after its own entry's text in the lorebook section", async () => {
    const { addEntry, prepare } = await setup();
    addEntry("Signal");
    addEntry("Beacon");
    const prepared = await prepare();
    const { compileRequest } = await import("@/lib/ai/provider");
    const parts = (compileRequest(prepared.request).body.messages as Array<{ content: Array<{ type: string; text?: string }> }>)[1].content;
    const imageIndexes = parts.flatMap((part, index) => part.type === "image_url" ? [index] : []);
    expect(imageIndexes).toHaveLength(2);
    for (const index of imageIndexes) {
      const name = /"(.+)"/.exec(parts[index - 1].text!)![1];
      expect(parts[index - 2].text).toMatch(new RegExp(`${name} reference\\.$`));
    }
    expect(parts.at(-1)!.text).toMatch(/\*\*\*\nExamine the signal\.$/);
  });

  it("trims the story to make room for an entry's image instead of overflowing the context", async () => {
    const { story, stories, addEntry, prepare } = await setup();
    const current = stories.getStory(story.id)!;
    stories.commitDocument(story.id, current.revision, { type: "doc", content: Array.from({ length: 700 }, (_, index) => ({ type: "paragraph", content: [{ type: "text", text: `Line ${index}: the signal pulsed again over the quiet harbor.` }] })) });
    addEntry("Signal");
    vi.stubGlobal("fetch", countingFetch(300));
    const prepared = await prepare();
    expect(prepared.context.loreImages).toMatchObject([{ sent: true, tokens: expect.any(Number) }]);
    expect(prepared.context.loreImages![0].tokens).toBeGreaterThanOrEqual(300);
    expect(prepared.context.requestTokens! + 64).toBeLessThanOrEqual(4096);
    expect(prepared.request.messages[1].images).toHaveLength(1);
    expect(prepared.context.messages[1].content).not.toContain("Line 0:");
    expect(prepared.context.messages[1].content).toContain("Line 699:");
  });

  it("keeps an entry's text but leaves its image out when no context is left for it", async () => {
    const { addEntry, prepare } = await setup();
    addEntry("Signal");
    vi.stubGlobal("fetch", countingFetch(5000));
    const prepared = await prepare();
    expect(prepared.request.messages.some((message) => message.images?.length)).toBe(false);
    expect(prepared.context.messages[1].content).toContain("Signal reference.");
    expect(prepared.context.loreImages).toMatchObject([{ sent: false, reason: "Not enough context left for the image" }]);
  });

  it("measures an image's tokens once and reuses the count", async () => {
    const { addEntry, prepare } = await setup();
    addEntry("Signal");
    const fetch = countingFetch(300);
    vi.stubGlobal("fetch", fetch);
    await prepare();
    await prepare();
    const measurements = fetch.mock.calls.filter(([, init]) => (JSON.parse(String(init.body)) as { messages: unknown[] }).messages.length === 1);
    expect(measurements).toHaveLength(2);
  });

  it("sends text without the images when the backend cannot count image input", async () => {
    const { addEntry, prepare } = await setup();
    addEntry("Signal");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
    const prepared = await prepare();
    expect(prepared.request.messages.some((message) => message.images?.length)).toBe(false);
    expect(prepared.context.messages[1].content).toContain("Signal reference.");
    expect(prepared.context.loreImages).toMatchObject([{ sent: false, reason: "Backend could not count image input" }]);
  });

});
