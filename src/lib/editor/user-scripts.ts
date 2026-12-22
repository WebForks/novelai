import { v4 as uuidv4 } from "uuid";
import type { z } from "zod";
import { userScriptResultSchema, type userScriptSchema } from "@/domain/models";

export type UserScript = z.infer<typeof userScriptSchema>;
export type UserScriptResult = { text?: string; memory?: string; authorsNote?: string };
export type UserScriptInput = Readonly<{ text: string; memory: string; authorsNote: string; title: string }>;

export const USER_SCRIPT_TIMEOUT_MS = 3_000;
export const USER_SCRIPT_TEXT_LIMIT = 1_000_000;
const FIELD_LIMIT = 100_000;

export function validateUserScriptResult(value: unknown): UserScriptResult {
  if (!value || typeof value !== "object" || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new Error("Return a plain object containing text, memory, or authorsNote.");
  }
  const result: UserScriptResult = {};
  for (const key of Reflect.ownKeys(value)) {
    if (key !== "text" && key !== "memory" && key !== "authorsNote") throw new Error("Script result contains an unknown field.");
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !("value" in field) || typeof field.value !== "string") throw new Error(`${key} must be a string.`);
    if (field.value.length > (key === "text" ? USER_SCRIPT_TEXT_LIMIT : FIELD_LIMIT)) throw new Error(`${key} exceeds the character limit.`);
    result[key] = field.value;
  }
  return Object.keys(result).length ? userScriptResultSchema.parse(result) : result;
}

// This program only runs in an opaque-origin worker. Capture the bridge and validation
// primitives before executing source, which cannot see this function's lexical scope.
const WORKER_PROGRAM = `(() => {
  "use strict";
  const send = self.postMessage.bind(self);
  const ownKeys = Reflect.ownKeys;
  const descriptor = Object.getOwnPropertyDescriptor;
  const prototype = Object.getPrototypeOf;
  const plainPrototype = Object.prototype;
  const freeze = Object.freeze;
  const compile = Function;
  const hasOwn = Function.call.bind(Object.prototype.hasOwnProperty);
  const slice = Function.call.bind(String.prototype.slice);
  const blocked = ["postMessage", "Worker", "SharedWorker", "importScripts", "fetch", "XMLHttpRequest", "WebSocket", "EventSource"];
  for (let index = 0; index < blocked.length; index++) {
    try { Object.defineProperty(self, blocked[index], { value: undefined, configurable: false, writable: false }); } catch {}
  }
  for (let scope = prototype(self); scope; scope = prototype(scope)) {
    for (let index = 0; index < blocked.length; index++) {
      if (hasOwn(scope, blocked[index])) {
        try { Object.defineProperty(scope, blocked[index], { value: undefined, configurable: false, writable: false }); } catch {}
      }
    }
  }
  self.onmessage = async (event) => {
    self.onmessage = null;
    try {
      const input = freeze(event.data.input);
      const value = await compile("input", '"use strict";\\n' + event.data.source)(input);
      if (!value || typeof value !== "object" || (prototype(value) !== plainPrototype && prototype(value) !== null)) throw new Error("Return a plain object containing text, memory, or authorsNote.");
      const result = { __proto__: null };
      const keys = ownKeys(value);
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index];
        if (key !== "text" && key !== "memory" && key !== "authorsNote") throw new Error("Script result contains an unknown field.");
        const field = descriptor(value, key);
        if (!field || !hasOwn(field, "value") || typeof field.value !== "string") throw new Error("Result fields must be strings, not accessors or other values.");
        if (field.value.length > (key === "text" ? ${USER_SCRIPT_TEXT_LIMIT} : ${FIELD_LIMIT})) throw new Error("Script result exceeds the character limit.");
        result[key] = field.value;
      }
      send({ type: "result", result });
    } catch (cause) {
      let message = "Script execution failed.";
      try {
        if (cause && typeof cause.message === "string") message = slice(cause.message, 0, 1000);
      } catch {}
      send({ type: "error", error: message });
    }
  };
})();`;

function sandboxDocument(nonce: string) {
  // No application origin, remote script, network, image, form, or navigation access.
  // unsafe-eval is needed only by the worker's Function constructor, never the page.
  const policy = `default-src 'none'; script-src 'nonce-${nonce}' 'unsafe-eval'; worker-src blob:; connect-src 'none'; img-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`;
  const program = `(() => {
    "use strict";
    const nonce = ${JSON.stringify(nonce)};
    let worker = null, workerUrl = null, timer = null, started = false;
    const cleanup = () => { if (worker) worker.terminate(); worker = null; if (workerUrl) URL.revokeObjectURL(workerUrl); workerUrl = null; clearTimeout(timer); };
    const finish = (payload) => { cleanup(); parent.postMessage({ nonce, ...payload }, "*"); };
    addEventListener("pagehide", cleanup);
    addEventListener("message", (event) => {
      if (event.source !== parent || event.data?.nonce !== nonce) return;
      if (event.data.type === "cancel") { cleanup(); return; }
      if (started || event.data.type !== "run") return;
      started = true;
      try {
        workerUrl = URL.createObjectURL(new Blob([${JSON.stringify(WORKER_PROGRAM)}], { type: "text/javascript" }));
        worker = new Worker(workerUrl);
        worker.onmessage = (message) => finish(message.data);
        worker.onerror = (error) => { error.preventDefault(); finish({ type: "error", error: "Script worker failed to start or execute." }); };
        timer = setTimeout(() => finish({ type: "error", error: "Script timed out after 3 seconds." }), ${USER_SCRIPT_TIMEOUT_MS});
        worker.postMessage({ source: event.data.source, input: event.data.input });
      } catch { finish({ type: "error", error: "This browser could not start the isolated script worker." }); }
    });
    parent.postMessage({ nonce, type: "ready" }, "*");
  })();`;
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><script nonce="${nonce}">${program.replace(/</g, "\\u003c")}</script>`;
}

export function runUserScript(source: string, input: UserScriptInput, signal?: AbortSignal): Promise<UserScriptResult> {
  const { promise, resolve, reject } = Promise.withResolvers<UserScriptResult>();
  if (signal?.aborted) { reject(new DOMException("Script cancelled", "AbortError")); return promise; }
  if (source.length > 100_000) { reject(new Error("Script source exceeds 100,000 characters.")); return promise; }
  if (input.text.length > USER_SCRIPT_TEXT_LIMIT || input.memory.length > FIELD_LIMIT || input.authorsNote.length > FIELD_LIMIT || input.title.length > 240) {
    reject(new Error("Story input exceeds the script character limits.")); return promise;
  }
  const nonce = uuidv4();
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.title = "Isolated user script runtime";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  let settled = false;
  let started = false;
  let timer: number;
  const cleanup = () => {
    window.clearTimeout(timer);
    window.removeEventListener("message", receive);
    signal?.removeEventListener("abort", abort);
    try {
      const target = frame.contentWindow;
      if (target) target.postMessage.call(target, { nonce, type: "cancel" }, { targetOrigin: "*" });
    } finally { frame.remove(); }
  };
  const finish = (error?: Error, result?: UserScriptResult) => {
    if (settled) return;
    settled = true;
    try { cleanup(); }
    finally { if (error) reject(error); else resolve(result!); }
  };
  const abort = () => finish(new DOMException("Script cancelled", "AbortError"));
  const receive = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow || event.origin !== "null" || event.data?.nonce !== nonce || settled) return;
    if (event.data.type === "ready" && !started) {
      started = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => finish(new Error("Script timed out after 3 seconds.")), USER_SCRIPT_TIMEOUT_MS + 250);
      const target = frame.contentWindow;
      if (target) target.postMessage.call(target, { nonce, type: "run", source, input }, { targetOrigin: "*" });
    } else if (event.data.type === "result" && started) {
      try { finish(undefined, validateUserScriptResult(event.data.result)); }
      catch (cause) { finish(cause instanceof Error ? cause : new Error("Invalid script result.")); }
    } else if (event.data.type === "error") {
      finish(new Error(typeof event.data.error === "string" ? event.data.error.slice(0, 1000) : "Script execution failed."));
    }
  };
  window.addEventListener("message", receive);
  signal?.addEventListener("abort", abort, { once: true });
  timer = window.setTimeout(() => finish(new Error("The isolated script runtime could not start.")), 5_000);
  frame.srcdoc = sandboxDocument(nonce);
  try { document.body.append(frame); } catch { finish(new Error("Could not create the isolated script runtime.")); }
  return promise;
}
