import type Database from "better-sqlite3";
import type * as AiProvider from "@/lib/ai/provider";
import type { GenerationRequest } from "@/lib/ai/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { readSseEvents } from "@/lib/ai/sse";

vi.mock("@/lib/ai/provider", async (importOriginal) => {
  const actual = await importOriginal<typeof AiProvider>();
  return { ...actual, resolveModel: () => ({ model: actual.demoModel, provider: {
    listModels: () => [actual.demoModel],
    async *stream(request: GenerationRequest) {
      yield { type: "finish" as const, finishReason: request.settings.temperature === 1 ? "length" : "stop" };
    },
  } }) };
});

declare global { var textStudioDb: Database.Database | undefined }

describe("empty generation outcomes", () => {
  let directory = "";
  afterEach(() => {
    globalThis.textStudioDb?.close();
    delete globalThis.textStudioDb;
    vi.unstubAllEnvs();
    vi.resetModules();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it.each([
    { temperature: 1, code: "OUTPUT_LIMIT_EXHAUSTED" },
    { temperature: 2, code: "EMPTY_OUTPUT" },
  ])("reports $code without creating history or retaining the generation lock", async ({ temperature, code }) => {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-empty-output-"));
    vi.stubEnv("DATABASE_URL", `file:${path.join(directory, "generation.sqlite")}`);
    // Load the repository and route only after setting up isolated storage.
    const stories = await import("@/db/repositories/stories");
    const route = await import("@/app/api/stories/[storyId]/generate/route");
    const sessions = await import("@/lib/ai/generation-session");
    let story = stories.createStory({ title: "Empty output" });
    story = stories.updateStory(story.id, story.revision, { generationSettings: { temperature } });
    const before = stories.storySnapshot(story.id);
    const request = new NextRequest(`http://localhost/api/stories/${story.id}/generate`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: crypto.randomUUID(), expectedRevision: story.revision, baseNodeId: story.currentNodeId }),
    });
    const response = await route.POST(request, { params: Promise.resolve({ storyId: story.id }) });
    const events = [];
    for await (const record of readSseEvents(response.body!)) events.push(JSON.parse(record.data));
    expect(events.at(-1)).toMatchObject({ type: "error", code });
    expect(events.some(event => event.type === "done")).toBe(false);
    expect(stories.storySnapshot(story.id)).toEqual(before);
    expect(sessions.hasActiveGeneration(story.id)).toBe(false);
  });
});
