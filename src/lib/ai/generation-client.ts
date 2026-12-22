import { readSseEvents } from "@/lib/ai/sse";
import { retryDelay } from "@/lib/editor/story-sync";

// Follows one reply while the server writes it, through a connection that may drop. A phone that sleeps or switches apps loses
// the stream, but the reply goes on and is saved on the server. When the stream ends without the reply's final event, this
// reconnects (on a backoff, or at once when the app is back on screen or online) and attaches to the reply again; the server then
// sends what was missed (the text the reply streams onto, and all of the reply so far) and the rest as it comes.
export type GenerationEvent = { type: string; [key: string]: unknown };
export type FollowOutcome =
  // The reply's done or error event was handled.
  | { outcome: "finished" }
  // The server no longer knows the reply (it restarted): what streamed in is all there is.
  | { outcome: "lost" }
  // The server answered with an error instead of a stream, such as another reply already running for the story.
  | { outcome: "refused"; status: number; event: GenerationEvent }
  // The caller stopped following.
  | { outcome: "cancelled" };
export type FollowOptions = {
  storyId: string;
  requestId: string;
  // Sends the request that starts the reply; null to only attach to one already running.
  start: ((signal: AbortSignal) => Promise<Response>) | null;
  // The route the reply runs under, which attaching asks again with ?requestId=: the story's generate route unless given.
  route?: string;
  onEvent: (event: GenerationEvent) => void | Promise<void>;
  // Called each time the stream was lost, before reconnecting.
  onReconnecting?: (attempt: number) => void;
  // Calls the listener when it is worth trying again at once (the app back on screen, the network back); returns an unsubscribe.
  wake?: (listener: () => void) => () => void;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  // A connection silent this long is dead: the server sends a keep-alive comment every 15 seconds.
  silenceMs?: number;
  random?: () => number;
};

export async function followGeneration(options: FollowOptions): Promise<FollowOutcome> {
  const { storyId, requestId, onEvent, onReconnecting, wake = () => () => {}, signal, silenceMs = 40_000, random = Math.random } = options;
  const route = options.route ?? `/api/stories/${storyId}/generate`;
  const fetchImpl = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  let start = options.start, startResent = false, attempt = 0;
  for (;;) {
    if (signal?.aborted) return { outcome: "cancelled" };
    const connection = new AbortController(), abort = () => connection.abort();
    signal?.addEventListener("abort", abort);
    try {
      let response: Response;
      try {
        response = start ? await start(connection.signal) : await fetchImpl(`${route}?requestId=${encodeURIComponent(requestId)}`, { signal: connection.signal, cache: "no-store" });
      } catch (error) {
        if (signal?.aborted) return { outcome: "cancelled" };
        // The request starting the reply got no answer. The server may have started it anyway, and the same request sent again
        // attaches to that reply instead of starting another, so it is sent once more before giving up.
        if (start) { if (startResent) throw error; startResent = true; await pause(retryDelay(0, random()), wake, signal); continue; }
        onReconnecting?.(++attempt);
        await pause(retryDelay(attempt - 1, random()), wake, signal);
        continue;
      }
      start = null;
      if (!response.ok) {
        if (response.status === 502 || response.status === 503 || response.status === 504) {
          onReconnecting?.(++attempt);
          await pause(retryDelay(attempt - 1, random()), wake, signal);
          continue;
        }
        const event = await errorEvent(response);
        if (response.status === 404 && event.code === "GENERATION_NOT_FOUND") return { outcome: "lost" };
        return { outcome: "refused", status: response.status, event };
      }
      if (!response.body) throw new Error("No generation stream");
      if (await readEvents(response.body, connection, onEvent, wake, silenceMs)) return { outcome: "finished" };
    } finally {
      signal?.removeEventListener("abort", abort);
    }
    if (signal?.aborted) return { outcome: "cancelled" };
    onReconnecting?.(++attempt);
    await pause(retryDelay(attempt - 1, random()), wake, signal);
  }
}

// Reads events until the reply's done or error event (true), or until the connection is lost (false): it ends early, errors, or
// stays silent past silenceMs. When the app comes back on screen after a quiet spell, the connection is replaced at once rather
// than trusted, since a phone often kills connections in the background without a word.
async function readEvents(body: ReadableStream<Uint8Array>, connection: AbortController, onEvent: FollowOptions["onEvent"], wake: NonNullable<FollowOptions["wake"]>, silenceMs: number) {
  let last = Date.now();
  const watched = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) { last = Date.now(); controller.enqueue(chunk); } }));
  const watchdog = setInterval(() => { if (Date.now() - last > silenceMs) connection.abort(); }, Math.max(250, Math.min(5000, silenceMs / 4)));
  const unwake = wake(() => { if (Date.now() - last > 5000) connection.abort(); });
  try {
    for await (const record of readSseEvents(watched, undefined, { strict: true })) {
      let event: unknown;
      try { event = JSON.parse(record.data); } catch { throw new Error("Generation stream was malformed"); }
      if (!event || typeof event !== "object" || !("type" in event) || typeof event.type !== "string") continue;
      await onEvent(event as GenerationEvent);
      if (event.type === "done" || event.type === "error") return true;
    }
    return false;
  } catch (error) {
    if (connection.signal.aborted || error instanceof TypeError || (error instanceof DOMException && error.name === "AbortError")) return false;
    throw error;
  } finally {
    clearInterval(watchdog);
    unwake();
    connection.abort();
  }
}

// The route refuses with one event; a proxy or an older server may answer with JSON or a page instead.
async function errorEvent(response: Response): Promise<GenerationEvent> {
  const text = await response.text().catch(() => "");
  try {
    const value = JSON.parse(text.match(/^data: (.*)$/m)?.[1] ?? text) as Record<string, unknown>;
    if (value && typeof value === "object") return typeof value.type === "string" ? value as GenerationEvent : { type: "error", code: value.code ?? value.error, message: value.message ?? value.error };
  } catch { /* not JSON */ }
  return { type: "error", code: "REQUEST_FAILED", message: `Generation request failed (${response.status})` };
}

function pause(ms: number, wake: NonNullable<FollowOptions["wake"]>, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false, unwake: () => void = () => {};
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unwake();
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish);
    unwake = wake(finish);
    if (settled) unwake();
  });
}
