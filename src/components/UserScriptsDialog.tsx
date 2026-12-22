"use client";

import { v4 as uuidv4 } from "uuid";
import * as Dialog from "@radix-ui/react-dialog";
import { Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { userScriptsSchema } from "@/domain/models";
import { documentText } from "@/lib/editor/history";
import { runUserScript, type UserScript, type UserScriptInput, type UserScriptResult } from "@/lib/editor/user-scripts";

export type UserScriptsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storyId: string;
  scripts: UserScript[];
  onSave: (scripts: UserScript[]) => Promise<void>;
  onBeforeRun: () => Promise<void>;
  onApply: (result: UserScriptResult, expectedRevision: number) => Promise<void>;
};

type Snapshot = { input: UserScriptInput; revision: number; currentNodeId: string };
type Preview = { result: UserScriptResult; snapshot: Snapshot };
const FIELD_LABELS = { text: "Story text", memory: "Memory", authorsNote: "Author’s Note" };

async function fetchSnapshot(storyId: string, signal: AbortSignal): Promise<Snapshot> {
  const response = await fetch(`/api/stories/${encodeURIComponent(storyId)}`, { signal, cache: "no-store" });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Could not load the current story.");
  const story = payload.story;
  if (!story || typeof story.revision !== "number" || typeof story.currentNodeId !== "string") throw new Error("The story snapshot is invalid.");
  return {
    input: { text: documentText(payload.document), memory: story.memory ?? "", authorsNote: story.authors_note ?? "", title: story.title ?? "" },
    revision: story.revision,
    currentNodeId: story.currentNodeId,
  };
}

export function UserScriptsDialog(props: UserScriptsDialogProps) {
  const restoreFocus = useRef<HTMLElement | null>(null);
  return <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
    <Dialog.Portal><Dialog.Overlay className="action-dialog-overlay" />
      <Dialog.Content className="action-dialog user-scripts-dialog" onOpenAutoFocus={() => { restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }} onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus.current?.focus(); }}>
        <header className="user-scripts-header"><Dialog.Title>User Scripts</Dialog.Title><Dialog.Close aria-label="Close user scripts"><X size={20} /></Dialog.Close></header>
        <Dialog.Description>Manual Text Studio scripts run only when you click Run. They are not compatible with the NovelAI scripting API and never run during generation.</Dialog.Description>
        {props.open && <ScriptsEditor key={props.storyId} {...props} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function ScriptsEditor({ storyId, scripts, onSave, onBeforeRun, onApply }: UserScriptsDialogProps) {
  const [drafts, setDrafts] = useState<UserScript[]>(() => scripts.map((script) => ({ ...script })));
  const [selectedId, setSelectedId] = useState(scripts[0]?.id ?? "");
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<"" | "saving" | "running" | "applying">("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => { operation.current?.abort(); }, []);
  const selected = drafts.find((script) => script.id === selectedId);
  const changedFields = preview ? (Object.keys(preview.result) as (keyof UserScriptResult)[]) : [];

  const updateSelected = (patch: Partial<UserScript>) => {
    setDrafts((items) => items.map((script) => script.id === selectedId ? { ...script, ...patch } : script));
    setDirty(true); setPreview(null); setStatus(""); setError("");
  };
  const save = async () => {
    if (pending) return;
    const controller = new AbortController(); operation.current = controller;
    setPending("saving"); setError(""); setStatus(""); setPreview(null);
    try {
      const parsed = userScriptsSchema.safeParse(drafts);
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid scripts.");
      await onSave(parsed.data);
      if (controller.signal.aborted) return;
      setDrafts(parsed.data); setDirty(false); setStatus("Scripts saved. Saving does not execute scripts.");
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not save scripts."); }
    finally { if (!controller.signal.aborted) setPending(""); }
  };
  const run = async () => {
    if (pending || !selected?.enabled || !selected.source.trim()) return;
    const controller = new AbortController(); operation.current = controller;
    setPending("running"); setError(""); setStatus(""); setPreview(null);
    try {
      await onBeforeRun();
      if (controller.signal.aborted) return;
      const snapshot = await fetchSnapshot(storyId, controller.signal);
      const result = await runUserScript(selected.source, snapshot.input, controller.signal);
      if (controller.signal.aborted) return;
      const changes: UserScriptResult = {};
      for (const key of Object.keys(result) as (keyof UserScriptResult)[]) if (result[key] !== snapshot.input[key]) changes[key] = result[key];
      setPreview({ result: changes, snapshot });
      setStatus(Object.keys(changes).length ? "Preview ready. Nothing has been applied." : "The script returned no changes. Nothing has been applied.");
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Script execution failed."); }
    finally { if (!controller.signal.aborted) setPending(""); }
  };
  const apply = async () => {
    if (pending || !preview || !changedFields.length) return;
    const controller = new AbortController(); operation.current = controller;
    setPending("applying"); setError(""); setStatus("");
    try {
      await onBeforeRun();
      if (controller.signal.aborted) return;
      const fresh = await fetchSnapshot(storyId, controller.signal);
      if (fresh.revision !== preview.snapshot.revision || fresh.currentNodeId !== preview.snapshot.currentNodeId) {
        setPreview(null);
        throw new Error("The story changed after this preview. Run the script again before applying.");
      }
      if (controller.signal.aborted) return;
      await onApply(preview.result, preview.snapshot.revision);
      if (!controller.signal.aborted) { setPreview(null); setStatus("Changes applied."); }
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not apply script changes."); }
    finally { if (!controller.signal.aborted) setPending(""); }
  };

  return <>
    <p className="user-scripts-hint">Scripts receive a read-only <code>input</code> with <code>text</code>, <code>memory</code>, <code>authorsNote</code>, and <code>title</code>. Write a JavaScript function body returning a plain object with only the fields to change. Example: <code>{'return { memory: input.memory.trim() };'}</code></p>
    <p className="user-scripts-hint">Runs in an isolated worker with a 3-second limit and no network, application storage, or credential access. Output limits: 1,000,000 story characters; 100,000 per context field. Review imported or pasted code before running it. Closing discards unsaved script edits and unapplied previews.</p>
    <div className="user-scripts-toolbar">
      <label>Script<select aria-label="Select user script" value={selectedId} disabled={Boolean(pending) || !drafts.length} onChange={(event) => { setSelectedId(event.target.value); setPreview(null); setError(""); setStatus(""); }}>
        {!drafts.length && <option value="">No scripts</option>}
        {drafts.map((script) => <option key={script.id} value={script.id}>{script.name || "Untitled script"}{script.enabled ? "" : " (disabled)"}</option>)}
      </select></label>
      <button type="button" disabled={Boolean(pending) || drafts.length >= 32} onClick={() => {
        const script: UserScript = { id: uuidv4(), name: "Untitled script", source: "", enabled: true };
        setDrafts((items) => [...items, script]); setSelectedId(script.id); setDirty(true); setPreview(null); setError(""); setStatus("");
      }}><Plus size={16} />Add script</button>
      <button type="button" disabled={Boolean(pending) || !selected} onClick={() => {
        const remaining = drafts.filter((script) => script.id !== selectedId);
        setDrafts(remaining); setSelectedId(remaining[0]?.id ?? ""); setDirty(true); setPreview(null); setError(""); setStatus("Script removed from draft. Save scripts to persist deletion.");
      }}><Trash2 size={16} />Delete script</button>
    </div>
    {selected ? <div className="user-scripts-editor">
      <label>Name<input aria-label="Script name" value={selected.name} maxLength={120} disabled={Boolean(pending)} onChange={(event) => updateSelected({ name: event.target.value })} /></label>
      <label className="user-scripts-enabled"><input type="checkbox" checked={selected.enabled} disabled={Boolean(pending)} onChange={(event) => updateSelected({ enabled: event.target.checked })} />Enabled for manual runs</label>
      <label>Function body<textarea className="user-scripts-source" aria-label="Script function body" value={selected.source} maxLength={100_000} spellCheck={false} disabled={Boolean(pending)} onChange={(event) => updateSelected({ source: event.target.value })} placeholder="Enter your JavaScript function body here." /></label>
      <p className="user-scripts-hint">Run uses the selected draft and the current story after pending edits are saved. Save scripts stores the script list without changing story text.</p>
    </div> : <p className="user-scripts-empty">No user scripts yet. Add a script to write or paste your own JavaScript.</p>}
    <div className="action-dialog-actions user-scripts-actions">
      <button type="button" disabled={Boolean(pending) || !dirty} onClick={() => void save()}>{pending === "saving" ? "Saving…" : "Save scripts"}</button>
      <button type="button" disabled={Boolean(pending) || !selected?.enabled || !selected?.source.trim()} onClick={() => void run()}>{pending === "running" ? "Running…" : "Run selected draft"}</button>
      {pending === "running" && <button type="button" onClick={() => { operation.current?.abort(); setPending(""); setStatus("Run cancelled. Nothing has been applied."); }}>Cancel run</button>}
      <span>{dirty ? "Unsaved script changes" : ""}</span>
    </div>
    {error && <p className="action-dialog-error" role="alert">{error}</p>}
    <p className="user-scripts-status" role="status" aria-live="polite">{status || (pending === "running" ? "Loading current story and running script…" : pending === "applying" ? "Applying changes…" : "")}</p>
    {preview && <section className="user-scripts-preview" aria-label="Script result preview">
      <h3>Result preview</h3>
      {changedFields.length ? changedFields.map((field) => <label key={field}>{FIELD_LABELS[field]} — {preview.snapshot.input[field].length.toLocaleString()} → {preview.result[field]!.length.toLocaleString()} characters{preview.result[field] === "" ? " (will be cleared)" : ""}
        <textarea aria-label={`${FIELD_LABELS[field]} preview`} readOnly value={preview.result[field]} />
      </label>) : <p>No changes to preview.</p>}
      <p className="user-scripts-hint">Only the fields shown above will change. Applying story text replaces its contents through editor history; closing this dialog never applies a preview.</p>
      <div className="action-dialog-actions"><button type="button" disabled={Boolean(pending)} onClick={() => { setPreview(null); setStatus("Preview discarded. Nothing has been applied."); }}>Discard preview</button><button type="button" className="action-dialog-confirm" disabled={Boolean(pending) || !changedFields.length} onClick={() => void apply()}>{pending === "applying" ? "Applying…" : "Apply changes"}</button></div>
    </section>}
  </>;
}
