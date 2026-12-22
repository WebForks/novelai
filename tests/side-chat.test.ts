import type Database from "better-sqlite3";
import type * as AiProvider from "@/lib/ai/provider";
import type { GenerationRequest } from "@/lib/ai/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { readSseEvents } from "@/lib/ai/sse";
import { CHAT_SYSTEM_PROMPT, chatMessages } from "@/lib/chat/prompt";

// A provider whose answer the test writes a piece at a time; null ends it and "!fail" makes it fail. It keeps every request.
const provider = vi.hoisted(() => ({ requests: [] as GenerationRequest[], queue: [] as Array<string | null>, wake: () => {} }));
vi.mock("@/lib/ai/provider", async (importOriginal) => {
  const actual = await importOriginal<typeof AiProvider>();
  return { ...actual, resolveModel: () => ({ model: actual.demoModel, provider: {
    listModels: () => [actual.demoModel],
    async *stream(request: GenerationRequest, signal?: AbortSignal) {
      provider.requests.push(request);
      for (;;) {
        while (provider.queue.length) {
          const next = provider.queue.shift()!;
          if (next === null) { yield { type: "finish" as const, finishReason: "stop" }; return; }
          if (next === "!fail") throw new Error("PROVIDER_ERROR: Backend went away");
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
async function events(response: Response) { const all: Event[] = []; for await (const record of readSseEvents(response.body!)) all.push(JSON.parse(record.data)); return all; }

describe("side chat messages", () => {
  it("opens the first question with the story, so user and assistant turns alternate", () => {
    const context = [{ role: "system" as const, content: "System" }, { role: "user" as const, content: "Story text", images: [{ name: "Mara", url: "data:image/png;base64,AA", offset: 5 }] }];
    const messages = chatMessages(context, [{ question: "Who is Mara?", answer: "The keeper." }], "Where does she live?");
    expect(messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(messages[1]!.content).toBe("<story>\nStory text\n</story>\n\nWho is Mara?");
    // The image keeps its place in the story text.
    expect(messages[1]!.images).toEqual([{ name: "Mara", url: "data:image/png;base64,AA", offset: 5 + "<story>\n".length }]);
    expect(messages.slice(2).map((message) => message.content)).toEqual(["The keeper.", "Where does she live?"]);
    expect(chatMessages(context, [], "Who is Mara?")[1]!.content).toBe("<story>\nStory text\n</story>\n\nWho is Mara?");
  });
});

describe("side chat route", () => {
  let directory = "";
  afterEach(() => {
    provider.queue.length = 0; provider.requests.length = 0; provider.wake();
    globalThis.textStudioDb?.close();
    delete globalThis.textStudioDb;
    vi.unstubAllEnvs();
    vi.resetModules();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  async function setup() {
    directory = mkdtempSync(path.join(tmpdir(), "text-studio-chat-"));
    vi.stubEnv("DATABASE_URL", `file:${path.join(directory, "chat.sqlite")}`);
    const stories = await import("@/db/repositories/stories");
    const chat = await import("@/db/repositories/chat");
    const route = await import("@/app/api/stories/[storyId]/chat/route");
    const sessions = await import("@/lib/ai/generation-session");
    let story = stories.createStory({ title: "Chat" });
    story = stories.commitDocument(story.id, story.revision, documentWith("Mara opens the blue door.", "The keeper waits inside.")).story;
    const url = `http://localhost/api/stories/${story.id}/chat`;
    const ask = (requestId: string, question: string, storyId = story.id) => route.POST(new NextRequest(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId, question }) }), params(storyId));
    const list = async () => (await route.GET(new NextRequest(url), params(story.id))).json() as Promise<{ turns: Array<{ id: string; question: string; answer: string; finishReason: string }>; active: { requestId: string; question: string } | null }>;
    const attach = (requestId: string) => route.GET(new NextRequest(`${url}?requestId=${requestId}`), params(story.id));
    const remove = (body: unknown) => route.DELETE(new NextRequest(url, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), params(story.id));
    const textSoFar = (requestId: string) => sessions.runningGeneration(requestId)?.text ?? "";
    return { stories, chat, sessions, story, ask, list, attach, remove, textSoFar };
  }

  it("answers from the story with the chat's own prompt, saves the turn, and leaves the story alone", async () => {
    const { stories, story, ask, list } = await setup(), requestId = crypto.randomUUID();
    stories.updateStory(story.id, stories.getStory(story.id)!.revision, { prefill: "PREFILL-TEXT", memory: "Mara is the heir." });
    const revision = stories.getStory(story.id)!.revision;
    const reading = events(await ask(requestId, "  Who waits inside?  "));
    write("The ", "keeper.", null);
    const received = await reading;
    expect(received[0]).toMatchObject({ type: "meta", requestId, question: "Who waits inside?" });
    expect(received.at(-1)).toMatchObject({ type: "done", requestId, turn: { id: requestId, question: "Who waits inside?", answer: "The keeper.", finishReason: "stop" } });
    const request = provider.requests[0]!;
    expect(request.kind).toBe("chat");
    expect(request.messages[0]).toEqual({ role: "system", content: CHAT_SYSTEM_PROMPT });
    expect(request.messages[1]!.content).toContain("Mara opens the blue door.");
    expect(request.messages[1]!.content).toContain("Mara is the heir.");
    expect(request.messages[1]!.content.endsWith("Who waits inside?")).toBe(true);
    // The story's prefill is for continuing the story, not for answering about it.
    expect(JSON.stringify(request.messages)).not.toContain("PREFILL-TEXT");
    expect(await list()).toEqual({ turns: [expect.objectContaining({ id: requestId, answer: "The keeper." })], active: null });
    expect(stories.getStory(story.id)!.revision).toBe(revision);
  });

  it("sends earlier turns with a new question, newest last", async () => {
    const { chat, story, ask } = await setup();
    chat.saveChatTurn(story.id, { id: crypto.randomUUID(), question: "First?", answer: "One.", finishReason: "stop" });
    chat.saveChatTurn(story.id, { id: crypto.randomUUID(), question: "Second?", answer: "Two.", finishReason: "stop" });
    const reading = events(await ask(crypto.randomUUID(), "Third?"));
    write("Three.", null);
    await reading;
    const messages = provider.requests[0]!.messages;
    expect(messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "user", "assistant", "user"]);
    expect(messages[1]!.content.endsWith("First?")).toBe(true);
    expect(messages.slice(2).map((message) => message.content)).toEqual(["One.", "Second?", "Two.", "Third?"]);
  });

  it("leaves out the oldest turns once they pass their share of the context", async () => {
    const { chat, story, ask } = await setup(), long = "word ".repeat(700);
    for (const question of ["Oldest?", "Older?", "Newer?", "Newest?"]) chat.saveChatTurn(story.id, { id: crypto.randomUUID(), question, answer: long, finishReason: "stop" });
    const reading = events(await ask(crypto.randomUUID(), "Now?"));
    write("Fine.", null);
    await reading;
    // The demo model has 8,192 tokens of context, so earlier turns get about 2,000 of them: the two newest fit.
    const sent = provider.requests[0]!.messages.map((message) => message.content).join("\n");
    expect(sent).not.toContain("Oldest?");
    expect(sent).not.toContain("Older?");
    expect(sent).toContain("Newer?");
    expect(sent).toContain("Newest?");
  });

  it("finishes and saves an answer after its client goes away, and a client asking again gets it", async () => {
    const { ask, list, textSoFar } = await setup(), requestId = crypto.randomUUID();
    const reader = (await ask(requestId, "Who?")).body!.getReader();
    write("The keeper");
    await vi.waitFor(() => expect(textSoFar(requestId)).toBe("The keeper"));
    await reader.cancel();
    expect((await list()).active).toEqual({ requestId, question: "Who?" });
    write(" waits.", null);
    await vi.waitFor(async () => expect((await list()).turns).toHaveLength(1));
    expect(await events(await ask(requestId, "Who?"))).toEqual([expect.objectContaining({ type: "done", turn: expect.objectContaining({ answer: "The keeper waits." }) })]);
    expect(provider.requests).toHaveLength(1);
  });

  it("lets a client attach to an answer still being written and catch up", async () => {
    const { ask, attach, textSoFar } = await setup(), requestId = crypto.randomUUID();
    const reader = (await ask(requestId, "Who?")).body!.getReader();
    write("The keeper");
    await vi.waitFor(() => expect(textSoFar(requestId)).toBe("The keeper"));
    await reader.cancel();
    const watching = events(await attach(requestId));
    write(" waits.", null);
    const received = await watching;
    expect(received[0]).toMatchObject({ type: "meta", attached: true, question: "Who?" });
    expect(received[1]).toMatchObject({ type: "delta", text: "The keeper", replay: true });
    expect(received.at(-1)).toMatchObject({ type: "done", turn: expect.objectContaining({ answer: "The keeper waits." }) });
    const unknown = await attach(crypto.randomUUID());
    expect(unknown.status).toBe(404);
    expect(await events(unknown)).toEqual([expect.objectContaining({ code: "GENERATION_NOT_FOUND" })]);
  });

  it("answers one question at a time per story, without holding up the story's own replies", async () => {
    const { sessions, story, ask } = await setup(), first = crypto.randomUUID();
    const reader = (await ask(first, "Who?")).body!.getReader();
    await reader.read();
    expect(sessions.hasActiveGeneration(story.id)).toBe(false);
    const second = await ask(crypto.randomUUID(), "Where?");
    expect(second.status).toBe(409);
    expect(await events(second)).toEqual([expect.objectContaining({ code: "GENERATION_IN_PROGRESS", requestId: first })]);
    write("Here.", null);
    await reader.cancel();
  });

  it("keeps what a stopped answer wrote, and saves nothing for one stopped before it began", async () => {
    const { ask, list, remove, textSoFar } = await setup(), requestId = crypto.randomUUID();
    const reading = events(await ask(requestId, "Who?"));
    write("The keeper");
    await vi.waitFor(() => expect(textSoFar(requestId)).toBe("The keeper"));
    expect(await (await remove({ requestId })).json()).toMatchObject({ status: "stopped" });
    expect((await reading).at(-1)).toMatchObject({ type: "done", turn: expect.objectContaining({ answer: "The keeper", finishReason: "stopped" }) });
    const empty = crypto.randomUUID(), emptyReading = events(await ask(empty, "Where?"));
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    await remove({ requestId: empty });
    expect((await emptyReading).at(-1)).toMatchObject({ type: "error", code: "STOPPED_EMPTY" });
    expect((await list()).turns.map((turn) => turn.question)).toEqual(["Who?"]);
  });

  it("saves nothing when the answer fails, and says why without the backend's code", async () => {
    const { ask, list } = await setup(), reading = events(await ask(crypto.randomUUID(), "Who?"));
    write("The ", "!fail");
    expect((await reading).at(-1)).toMatchObject({ type: "error", code: "CHAT_FAILED", message: "Backend went away" });
    expect((await list()).turns).toEqual([]);
  });

  it("refuses an empty question, a story that doesn't exist, and a request id from another story", async () => {
    const { stories, ask } = await setup();
    const blank = await ask(crypto.randomUUID(), "   ");
    expect(blank.status).toBe(400);
    expect(await events(blank)).toEqual([expect.objectContaining({ message: "Write a question first." })]);
    expect((await ask(crypto.randomUUID(), "Who?", crypto.randomUUID())).status).toBe(404);
    const requestId = crypto.randomUUID(), reading = events(await ask(requestId, "Who?"));
    write("Her.", null);
    await reading;
    const other = stories.createStory({ title: "Other" });
    expect((await ask(requestId, "Who?", other.id)).status).toBe(409);
  });

  it("clears the chat, and the chat goes with its story", async () => {
    const { stories, chat, story, list, remove } = await setup();
    chat.saveChatTurn(story.id, { id: crypto.randomUUID(), question: "Who?", answer: "Her.", finishReason: "stop" });
    expect(await (await remove({ clear: true })).json()).toEqual({ turns: [] });
    expect((await list()).turns).toEqual([]);
    const id = crypto.randomUUID();
    chat.saveChatTurn(story.id, { id, question: "Who?", answer: "Her.", finishReason: "stop" });
    stories.deleteStory(story.id);
    expect(chat.chatTurn(id)).toBeNull();
  });
});
