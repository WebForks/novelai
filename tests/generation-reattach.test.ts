import type Database from "better-sqlite3";
import type * as AiProvider from "@/lib/ai/provider";
import type { GenerationRequest } from "@/lib/ai/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { readSseEvents } from "@/lib/ai/sse";

// A provider whose reply the test writes a piece at a time; null ends it and "!fail" makes it fail.
const provider = vi.hoisted(() => ({ calls: 0, queue: [] as Array<string | null>, wake: () => {} }));
vi.mock("@/lib/ai/provider", async (importOriginal) => {
  const actual = await importOriginal<typeof AiProvider>();
  return { ...actual, resolveModel: () => ({ model: actual.demoModel, provider: {
    listModels: () => [actual.demoModel],
    async *stream(_request: GenerationRequest, signal?: AbortSignal) {
      provider.calls++;
      for (;;) {
        while (provider.queue.length) {
          const next = provider.queue.shift()!;
          if (next === null) { yield { type: "finish" as const, finishReason: "stop" }; return; }
          if (next === "!fail") throw new Error("Backend went away");
          yield { type: "delta" as const, text: next };
        }
        if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
        await new Promise<void>((resolve) => { provider.wake = resolve; signal?.addEventListener("abort", () => resolve(), { once: true }); });
      }
    },
  } }) };
});
const write = (...pieces: Array<string | null>) => { provider.queue.push(...pieces); provider.wake(); };

declare global { var textStudioDb: Database.Database | undefined }
type Event = { type: string; [key: string]: unknown };
const documentWith = (...paragraphs: string[]) => ({ type: "doc", content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) });
const params = (storyId: string) => ({ params: Promise.resolve({ storyId }) });
const REPLY = " She steps out into the rain, where the night is cold and the street is empty.";

async function events(response: Response) { const all: Event[] = []; for await (const record of readSseEvents(response.body!)) all.push(JSON.parse(record.data)); return all; }

describe("replies that outlive their connection", () => {
  let directory = "";
  afterEach(() => {
    provider.queue.length = 0; provider.calls = 0; provider.wake();
    globalThis.textStudioDb?.close();
    delete globalThis.textStudioDb;
    vi.unstubAllEnvs();
    vi.resetModules();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  async function setup() {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-reattach-"));
    vi.stubEnv("DATABASE_URL", `file:${path.join(directory, "reattach.sqlite")}`);
    const stories = await import("@/db/repositories/stories");
    const route = await import("@/app/api/stories/[storyId]/generate/route");
    const document = await import("@/app/api/stories/[storyId]/document/route");
    const history = await import("@/app/api/stories/[storyId]/history/route");
    const sessions = await import("@/lib/ai/generation-session");
    let story = stories.createStory({ title: "Reattach" });
    story = stories.commitDocument(story.id, story.revision, documentWith("Mara opens the blue door.")).story;
    const body = (requestId: string, extra: Record<string, unknown> = {}) => JSON.stringify({ requestId, expectedRevision: story.revision, baseNodeId: story.currentNodeId, kind: "generation", ...extra });
    const post = (requestId: string, extra?: Record<string, unknown>) => route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: body(requestId, extra) }), params(story.id));
    const attach = (requestId: string, storyId = story.id) => route.GET(new NextRequest(`http://localhost/api/stories/${storyId}/generate?requestId=${requestId}`), params(storyId));
    const saved = (requestId: string) => stories.getNodes(story.id).filter((node) => node.requestId === requestId);
    const textSoFar = (requestId: string) => sessions.runningGeneration(requestId)?.text ?? "";
    return { stories, route, document, history, sessions, story, post, attach, saved, textSoFar };
  }

  it("finishes and saves a reply after its client goes away, and unlocks the story", async () => {
    const { sessions, story, post, saved } = await setup(), requestId = crypto.randomUUID();
    const reader = (await post(requestId)).body!.getReader();
    await reader.read();
    await reader.cancel();
    write(REPLY, null);
    await vi.waitFor(() => expect(saved(requestId)).toHaveLength(1));
    expect(sessions.hasActiveGeneration(story.id)).toBe(false);
  });

  it("sends a client that asks again what it missed, then the rest, without starting a second reply", async () => {
    const { post, saved, textSoFar } = await setup(), requestId = crypto.randomUUID();
    const first = (await post(requestId)).body!.getReader();
    write(REPLY.slice(0, 40));
    await vi.waitFor(() => expect(textSoFar(requestId).length).toBeGreaterThan(0));
    await first.cancel();
    const again = await post(requestId);
    const reading = events(again);
    write(REPLY.slice(40), null);
    const received = await reading;
    expect(received[0]).toMatchObject({ type: "meta", attached: true, baseDocument: documentWith("Mara opens the blue door.") });
    expect(received[1]).toMatchObject({ type: "delta", replay: true });
    const shown = received.filter((event) => event.type === "delta").map((event) => event.text).join("");
    expect(received.at(-1)).toMatchObject({ type: "done", requestId });
    expect(shown.trim()).toBe(REPLY.trim());
    expect(provider.calls).toBe(1);
    expect(saved(requestId)).toHaveLength(1);
  });

  it("attaches by request id to a running, a finished or a failed reply, and to nothing else", async () => {
    const { story, stories, post, attach } = await setup();
    const running = crypto.randomUUID(), reader = (await post(running)).body!.getReader();
    await reader.read();
    const watching = events(await attach(running));
    write(REPLY, null);
    expect((await watching).at(-1)).toMatchObject({ type: "done", requestId: running });
    await reader.cancel();
    // Finished: the saved reply comes back whole, with its metadata.
    expect(await events(await attach(running))).toEqual([expect.objectContaining({ type: "done", requestId: running, metadata: expect.objectContaining({ finishReason: "stop" }) })]);
    // Failed: how it ended is still known for a while.
    const failing = crypto.randomUUID(), failed = events(await post(failing, { expectedRevision: stories.getStory(story.id)!.revision, baseNodeId: stories.getStory(story.id)!.currentNodeId }));
    write("!fail");
    expect((await failed).at(-1)).toMatchObject({ type: "error", code: "GENERATION_FAILED" });
    expect(await events(await attach(failing))).toEqual([expect.objectContaining({ type: "error", code: "GENERATION_FAILED" })]);
    const unknown = await attach(crypto.randomUUID());
    expect(unknown.status).toBe(404);
    expect(await events(unknown)).toEqual([expect.objectContaining({ code: "GENERATION_NOT_FOUND" })]);
    const other = stories.createStory({ title: "Other" });
    expect((await attach(running, other.id)).status).toBe(409);
  });

  it("names the reply already running instead of preparing a second one", async () => {
    const { post } = await setup(), running = crypto.randomUUID(), reader = (await post(running)).body!.getReader();
    await reader.read();
    // Even from a device with an old revision: the running reply is reported before the request is checked against the story.
    const second = await post(crypto.randomUUID(), { expectedRevision: 0 });
    expect(second.status).toBe(409);
    expect(await events(second)).toEqual([expect.objectContaining({ type: "error", code: "GENERATION_IN_PROGRESS", requestId: running })]);
    write(REPLY, null);
    await reader.cancel();
  });

  it("stops a reply nobody is watching, keeps its text, and tells a client that comes back", async () => {
    const { route, story, post, attach, saved, textSoFar } = await setup(), requestId = crypto.randomUUID();
    const reader = (await post(requestId)).body!.getReader();
    write(REPLY.slice(0, 40));
    await vi.waitFor(() => expect(textSoFar(requestId).length).toBeGreaterThan(0));
    await reader.cancel();
    const stop = await route.DELETE(new NextRequest(`http://localhost/api/stories/${story.id}/generate`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId }) }), params(story.id));
    expect(await stop.json()).toMatchObject({ status: "stopped", value: { story: { id: story.id } } });
    expect(saved(requestId)).toHaveLength(1);
    expect(await events(await attach(requestId))).toEqual([expect.objectContaining({ type: "done", finishReason: "stopped" })]);
  });

  it("stops a reply that runs past the limit, keeping what it wrote", async () => {
    vi.stubEnv("TEXTSTUDIO_GENERATION_MAX_MS", "300");
    const { sessions, story, post, saved } = await setup(), requestId = crypto.randomUUID();
    const reading = events(await post(requestId));
    write(REPLY);
    const received = await reading;
    expect(received.at(-1)).toMatchObject({ type: "done", finishReason: "timeout" });
    expect(saved(requestId)).toHaveLength(1);
    expect(sessions.hasActiveGeneration(story.id)).toBe(false);
  });

  it("holds saves and version changes while a reply is written, so they can't make it fail", async () => {
    const { document, history, story, post } = await setup(), requestId = crypto.randomUUID();
    const reading = events(await post(requestId));
    const put = () => document.PUT(new NextRequest(`http://localhost/api/stories/${story.id}/document`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: story.revision, document: documentWith("Mara opens the red door.") }) }), params(story.id));
    const select = () => history.POST(new NextRequest(`http://localhost/api/stories/${story.id}/history`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: story.revision, nodeId: story.currentNodeId }) }), params(story.id));
    expect((await put()).status).toBe(423);
    expect((await select()).status).toBe(423);
    write(REPLY, null);
    expect((await reading).at(-1)).toMatchObject({ type: "done" });
    // The reply moved the story on, so a save from the old revision is now a conflict rather than a wait.
    expect((await put()).status).toBe(409);
  });
});
