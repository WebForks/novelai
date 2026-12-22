"use client";

import { v4 as uuidv4 } from "uuid";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, MessagesSquare, Square, Trash2, X } from "lucide-react";
import { followGeneration, type GenerationEvent } from "@/lib/ai/generation-client";
import { api, ApiError } from "@/lib/client-api";
import { CHAT_QUESTION_CHARS } from "@/lib/chat/prompt";
import { ConfirmDialog } from "./ActionDialog";
import { SendIcon } from "./WorkspaceIcons";

type Turn = { id: string; question: string; answer: string; finishReason: string; createdAt: number };
// The question being answered: asked here, or elsewhere (another device, or this one before it reloaded) and watched here.
type Pending = { requestId: string; question: string; text: string; phase: "waiting" | "streaming" | "reconnecting" };
// A passage the reader picked in the story to ask about; the id makes picking the same passage twice count again.
export type ChatDraft = { id: string; text: string };

const FINISH_NOTES: Record<string, string> = { stopped: "Stopped", length: "Cut off at the answer length limit" };

// Answers come as light Markdown: paragraphs, "-" or numbered lists, **bold**, *italics*, and `code`. Rendered as plain elements,
// never as HTML.
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)/g).map((part, index) => {
    if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.length > 2 && ((part.startsWith("*") && part.endsWith("*")) || (part.startsWith("_") && part.endsWith("_")))) return <em key={index}>{part.slice(1, -1)}</em>;
    return <Fragment key={index}>{part}</Fragment>;
  });
}
function AnswerText({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return <>{blocks.map((block, index) => {
    const lines = block.split("\n"), bullet = /^\s*[-*•]\s+/, numbered = /^\s*\d+[.)]\s+/;
    if (lines.every((line) => bullet.test(line))) return <ul key={index}>{lines.map((line, item) => <li key={item}>{inline(line.replace(bullet, ""))}</li>)}</ul>;
    if (lines.every((line) => numbered.test(line))) return <ol key={index}>{lines.map((line, item) => <li key={item}>{inline(line.replace(numbered, ""))}</li>)}</ol>;
    // A heading the model wrote anyway reads as a bold line.
    return <p key={index}>{lines.map((line, item) => { const heading = /^#{1,6}\s+/.test(line); return <Fragment key={item}>{item > 0 && <br />}{heading ? <strong>{inline(line.replace(/^#{1,6}\s+/, ""))}</strong> : inline(line)}</Fragment>; })}</p>;
  })}</>;
}

function Exchange({ question, answer, note, busy, onCopy }: { question: string; answer: string; note?: string; busy?: string; onCopy?: () => void }) {
  return <div className="side-chat-exchange">
    <p className="side-chat-question">{question}</p>
    <div className="side-chat-answer" aria-busy={busy ? "true" : undefined}>
      {answer ? <AnswerText text={answer} /> : <p className="side-chat-waiting">{busy}</p>}
      {(note || (busy && answer) || onCopy) && <div className="side-chat-meta">
        {busy && answer ? <span>{busy}</span> : note ? <span>{note}</span> : <span />}
        {onCopy && <button type="button" aria-label="Copy answer" title="Copy answer" onClick={onCopy}><Copy /></button>}
      </div>}
    </div>
  </div>;
}

// The side chat beside a story: questions about the story, answered by the story's model from the story as that model sees it.
// The chat is saved on the server, per story, so it is the same on every device.
export function SideChat({ storyId, open, onOpenChange, onBeforeAsk, wake, draft, inspectorOpen }: {
  storyId: string; open: boolean; onOpenChange: (open: boolean) => void;
  // Saves the story text first, so the answer reads what the reader sees.
  onBeforeAsk: () => Promise<void>;
  wake: (listener: () => void) => () => void;
  draft: ChatDraft | null;
  inspectorOpen: boolean;
}) {
  const [turns, setTurns] = useState<Turn[] | null>(null);
  const [pending, setPendingState] = useState<Pending | null>(null);
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [clearOpen, setClearOpen] = useState(false);
  const pendingRef = useRef<Pending | null>(null);
  const following = useRef<AbortController | null>(null);
  const loadSeq = useRef(0);
  const loadAbort = useRef<AbortController | null>(null);
  // Stop pressed before the server had started the answer; it is sent again once the answer starts.
  const stopWanted = useRef<string | null>(null);
  const loaded = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // The log follows the newest text until the reader scrolls up, and again once they scroll back to the bottom.
  const stick = useRef(true);
  const setPending = (next: Pending | null) => { pendingRef.current = next; setPendingState(next); };
  // The editor makes a new wake function each render; the latest one is used.
  const wakeRef = useRef(wake);
  useEffect(() => { wakeRef.current = wake; });
  const route = `/api/stories/${storyId}/chat`;

  const follow = async (requestId: string, question: string, start: ((signal: AbortSignal) => Promise<Response>) | null) => {
    const controller = new AbortController(); following.current?.abort(); following.current = controller;
    let text = "", saved = false;
    const show = (phase: Pending["phase"]) => { if (following.current === controller) setPending({ requestId, question, text, phase }); };
    // A question asked here that got no answer goes back in the box, unless the reader has started typing another.
    const giveBack = () => { if (start) setInput((current) => current.trim() ? current : question); };
    show("waiting");
    const onEvent = (event: GenerationEvent) => {
      if (following.current !== controller) return;
      if (event.type === "meta") { if (event.attached) text = ""; show("streaming"); if (stopWanted.current === requestId) { stopWanted.current = null; void stop(); } }
      else if (event.type === "delta" && typeof event.text === "string") { text += event.text; show("streaming"); }
      else if (event.type === "done" && event.turn && typeof event.turn === "object") { const turn = event.turn as Turn; saved = true; loadSeq.current += 1; loadAbort.current?.abort(); setTurns((list) => [...(list ?? []).filter((item) => item.id !== turn.id), turn]); setPending(null); }
      else if (event.type === "error") { giveBack(); if (event.code !== "STOPPED_EMPTY") setError(typeof event.message === "string" ? event.message : "The answer failed"); }
    };
    try {
      const outcome = await followGeneration({ storyId, requestId, start, route, onEvent, wake: (listener) => wakeRef.current(listener), signal: controller.signal, onReconnecting: () => show("reconnecting") });
      if (outcome.outcome === "refused") {
        giveBack();
        const other = typeof outcome.event.requestId === "string" ? outcome.event.requestId : null;
        setError(typeof outcome.event.message === "string" ? outcome.event.message : "The question couldn't be asked");
        // Another device asked first: show that answer as it comes.
        if (outcome.event.code === "GENERATION_IN_PROGRESS" && other && other !== requestId) { if (following.current === controller) following.current = null; setPending(null); void load(); return; }
      } else if (outcome.outcome === "lost" && !saved) { giveBack(); setError("The connection was lost before the answer finished."); void load(); }
    } catch (cause) {
      if (!controller.signal.aborted) { giveBack(); setError(cause instanceof Error ? cause.message : "The answer failed"); }
    } finally {
      if (following.current === controller) { following.current = null; setPending(null); }
    }
  };

  // The saved chat, and any answer still being written for this story, which is then followed here.
  const load = async () => {
    const seq = ++loadSeq.current;
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    try {
      const value = await api<{ turns: Turn[]; active: { requestId: string; question: string } | null }>(route, { timeoutMs: 20_000, cache: "no-store", signal: controller.signal });
      if (seq !== loadSeq.current || controller.signal.aborted) return;
      setTurns(value.turns);
      if (value.active && pendingRef.current?.requestId !== value.active.requestId && !following.current) void follow(value.active.requestId, value.active.question, null);
    } catch (cause) {
      if (seq !== loadSeq.current || controller.signal.aborted) return;
      setTurns((list) => list ?? []);
      setError(`Couldn't load the chat: ${cause instanceof Error ? cause.message : "the server didn't answer"}`);
    }
  };

  // The editor mounts one chat per story (keyed by its id). Opening loads the chat, and it is checked again each time it opens or
  // the app comes back, for questions asked on another device.
  useEffect(() => () => { loadSeq.current += 1; loadAbort.current?.abort(); following.current?.abort(); }, []);
  const reload = useRef(load);
  useEffect(() => { reload.current = load; });
  useEffect(() => {
    if (!open) return;
    if (!loaded.current || !pendingRef.current) { loaded.current = true; void reload.current(); }
    return wakeRef.current(() => { if (!pendingRef.current) void reload.current(); });
  }, [open]);
  // A passage picked in the story is quoted in the box, ready for the question.
  // One already there when the chat mounts was picked for another story's chat.
  const [quotedDraft, setQuotedDraft] = useState<ChatDraft | null>(draft);
  if (draft !== quotedDraft) {
    setQuotedDraft(draft);
    if (draft) {
      const quoted = draft.text.trim().split("\n").map((line) => `> ${line}`).join("\n");
      setInput((current) => `${current.trim() ? `${current.trimEnd()}\n\n` : ""}${quoted}\n\n`.slice(0, CHAT_QUESTION_CHARS));
    }
  }
  // Opening puts the cursor in the box, after any quoted passage.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => { const element = field.current; if (!element) return; element.focus({ preventScroll: true }); element.setSelectionRange(element.value.length, element.value.length); element.scrollTop = element.scrollHeight; });
    return () => cancelAnimationFrame(frame);
  }, [open, quotedDraft]);
  useEffect(() => { const element = log.current; if (element && stick.current) element.scrollTop = element.scrollHeight; }, [turns, pending, open]);

  const ask = async () => {
    const question = input.trim();
    if (!question || pendingRef.current) return;
    setError(""); setInput(""); stick.current = true;
    const requestId = uuidv4();
    await follow(requestId, question, async (signal) => {
      await onBeforeAsk().catch(() => {});
      return fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId, question }), signal });
    });
  };
  const stop = async () => {
    const active = pendingRef.current; if (!active) return;
    try {
      const result = await api<{ status?: string; value?: Turn }>(route, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: active.requestId }), timeoutMs: 20_000 });
      if (result.value && typeof result.value === "object") {
        const turn = result.value;
        loadSeq.current += 1; loadAbort.current?.abort();
        setTurns((list) => [...(list ?? []).filter((item) => item.id !== turn.id), turn]);
      }
      following.current?.abort(); following.current = null; setPending(null);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) {
        if (active.phase === "waiting") { stopWanted.current = active.requestId; return; }
        following.current?.abort(); following.current = null; setPending(null); void load(); return;
      }
      setError(cause instanceof Error ? cause.message : "Couldn't stop the answer");
    }
  };
  const clear = async () => {
    loadSeq.current += 1; loadAbort.current?.abort();
    following.current?.abort(); following.current = null; setPending(null);
    await api(route, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ clear: true }), timeoutMs: 20_000 });
    setTurns([]); setError("");
  };
  const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => setError("Couldn't copy the answer. Select it and copy it instead."));

  if (!open) return null;
  const empty = turns !== null && !turns.length && !pending;
  const busy = pending ? (pending.phase === "reconnecting" ? "Reconnecting… the answer is still being written." : pending.text ? "Answering…" : "Reading the story…") : undefined;
  return <aside className={`side-chat${inspectorOpen ? "" : " inspector-collapsed"}`} aria-label="Side chat">
    <header>
      <strong><MessagesSquare aria-hidden="true" /> Ask about the story</strong>
      <span>
        <button type="button" aria-label="Clear chat" title="Clear chat" disabled={!turns?.length && !pending} onClick={() => setClearOpen(true)}><Trash2 /></button>
        <button type="button" aria-label="Close side chat" title="Close" onClick={() => onOpenChange(false)}><X /></button>
      </span>
    </header>
    <div className="side-chat-log" ref={log} aria-live="polite" onScroll={(event) => { const element = event.currentTarget; stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40; }}>
      {turns === null && <p className="side-chat-empty">Loading…</p>}
      {empty && <div className="side-chat-empty">
        <p>Ask anything about this story: who someone is, what happened when, whether a detail fits, or ideas for what comes next.</p>
        <p>The answers come from the story&apos;s AI model, which reads the story as it does when writing: Memory, lore, notes, and as much of the text as fits. Nothing here changes the story.</p>
        <p>To ask about a passage, select it and choose <b>Ask in side chat</b> from the menu.</p>
      </div>}
      {turns?.map((turn) => <Exchange key={turn.id} question={turn.question} answer={turn.answer} note={FINISH_NOTES[turn.finishReason]} onCopy={() => copy(turn.answer)} />)}
      {pending && <Exchange question={pending.question} answer={pending.text} busy={busy} />}
    </div>
    {error && <p className="side-chat-error" role="alert"><span>{error}</span><button type="button" aria-label="Dismiss error" title="Dismiss" onClick={() => setError("")}><X /></button></p>}
    <form className="side-chat-form" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
      <textarea ref={field} aria-label="Question about the story" placeholder="Ask about your story…" rows={2} maxLength={CHAT_QUESTION_CHARS} value={input} onChange={(event) => setInput(event.target.value)}
        // Enter asks and Shift+Enter starts a new line; on a touch keyboard Enter is a new line and the button asks.
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !matchMedia("(pointer: coarse)").matches) { event.preventDefault(); void ask(); } }} />
      {pending
        ? <button type="button" className="side-chat-send" aria-label="Stop answer" title="Stop" onClick={() => void stop()}><Square /></button>
        : <button type="submit" className="side-chat-send" aria-label="Ask" title="Ask" disabled={!input.trim()}><SendIcon /></button>}
    </form>
    <ConfirmDialog open={clearOpen} onOpenChange={setClearOpen} title="Clear this chat?" description="Every question and answer in this story's side chat is deleted. The story itself isn't changed." confirmLabel="Clear chat" destructive onSubmit={clear} />
  </aside>;
}
