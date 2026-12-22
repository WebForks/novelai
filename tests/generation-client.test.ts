import { describe, expect, it, vi } from "vitest";
import { followGeneration, type GenerationEvent } from "@/lib/ai/generation-client";

const encoder = new TextEncoder();
const sse = (...events: object[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
// A response body like fetch's: it errors when its request is aborted, and can end early, fail, or stay open without a word.
function stream(text: string, signal: AbortSignal | undefined, ending: "close" | "fail" | "hang" = "close", status = 200) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (text) controller.enqueue(encoder.encode(text));
      signal?.addEventListener("abort", () => { try { controller.error(new DOMException("Aborted", "AbortError")); } catch { /* closed */ } });
      if (ending === "close") controller.close();
      // Failing at once would throw away what is still queued; a real connection delivers what arrived before it breaks.
      else if (ending === "fail") setTimeout(() => { try { controller.error(new TypeError("network error")); } catch { /* closed */ } }, 20);
    },
  });
  return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
}
const base = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Mara opens the door." }] }] };
const meta = { type: "meta", requestId: "r", nodeId: "n", responseSettings: {} };
// Reconnects at once instead of waiting out the backoff.
const instant = (listener: () => void) => { const timer = setTimeout(listener, 0); return () => clearTimeout(timer); };

describe("following a reply through a lost connection", () => {
  it("reattaches after the stream drops and takes the reply from what the server resends", async () => {
    const received: GenerationEvent[] = [], reconnects: number[] = [];
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => stream(sse({ ...meta, attached: true, baseDocument: base }, { type: "delta", text: " She steps out.", replay: true }, { type: "done", requestId: "r", snapshot: {} }), init?.signal ?? undefined));
    const outcome = await followGeneration({
      storyId: "s", requestId: "r", wake: instant, fetch: fetch as unknown as typeof globalThis.fetch,
      start: async (signal) => stream(sse(meta, { type: "delta", text: " She" }), signal, "fail"),
      onEvent: (event) => { received.push(event); },
      onReconnecting: (attempt) => reconnects.push(attempt),
    });
    expect(outcome).toEqual({ outcome: "finished" });
    expect(reconnects).toEqual([1]);
    expect(fetch).toHaveBeenCalledWith("/api/stories/s/generate?requestId=r", expect.anything());
    expect(received.map((event) => event.type)).toEqual(["meta", "delta", "meta", "delta", "done"]);
    expect(received[2]).toMatchObject({ attached: true, baseDocument: base });
  });

  it("reports a reply the server no longer knows as lost", async () => {
    const outcome = await followGeneration({
      storyId: "s", requestId: "r", wake: instant,
      fetch: (async () => new Response(sse({ type: "error", code: "GENERATION_NOT_FOUND", message: "gone" }), { status: 404 })) as unknown as typeof fetch,
      start: async (signal) => stream(sse(meta), signal, "close"),
      onEvent: () => {},
    });
    expect(outcome).toEqual({ outcome: "lost" });
  });

  it("sends the starting request once more when it got no answer, which the server treats as the same reply", async () => {
    let starts = 0;
    const outcome = await followGeneration({
      storyId: "s", requestId: "r", wake: instant, random: () => 0,
      start: async (signal) => { if (++starts === 1) throw new TypeError("Failed to fetch"); return stream(sse(meta, { type: "done", requestId: "r", snapshot: {} }), signal); },
      onEvent: () => {},
    });
    expect(outcome).toEqual({ outcome: "finished" });
    expect(starts).toBe(2);
  });

  it("passes on a refusal, such as another reply already running", async () => {
    const outcome = await followGeneration({
      storyId: "s", requestId: "r",
      start: async () => new Response(sse({ type: "error", code: "GENERATION_IN_PROGRESS", message: "busy", requestId: "other" }), { status: 409 }),
      onEvent: () => {},
    });
    expect(outcome).toEqual({ outcome: "refused", status: 409, event: expect.objectContaining({ code: "GENERATION_IN_PROGRESS", requestId: "other" }) });
  });

  it("treats a silent connection as lost", async () => {
    const reconnects: number[] = [];
    const outcome = await followGeneration({
      storyId: "s", requestId: "r", wake: instant, silenceMs: 200,
      fetch: (async (_url: string, init?: RequestInit) => stream(sse({ type: "done", requestId: "r", snapshot: {} }), init?.signal ?? undefined)) as unknown as typeof fetch,
      start: async (signal) => stream(sse(meta), signal, "hang"),
      onEvent: () => {},
      onReconnecting: (attempt) => reconnects.push(attempt),
    });
    expect(outcome).toEqual({ outcome: "finished" });
    expect(reconnects).toEqual([1]);
  });

  it("stops following when told to, even while waiting to reconnect", async () => {
    const controller = new AbortController();
    const following = followGeneration({
      storyId: "s", requestId: "r", random: () => 1, signal: controller.signal,
      start: async (signal) => stream(sse(meta), signal, "fail"),
      onEvent: () => {},
      onReconnecting: () => { setTimeout(() => controller.abort(), 10); },
    });
    expect(await following).toEqual({ outcome: "cancelled" });
  });
});
