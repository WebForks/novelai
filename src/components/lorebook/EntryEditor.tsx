"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronDown, CircleHelp, Eye, EyeOff, ImagePlus, Lightbulb, PanelsTopLeft, Plus, Trash2, X } from "lucide-react";
import type { LoreCategory, LoreEntry, LoreEntryInput } from "@/domain/models";
import { ConditionsEditor } from "./ConditionsEditor";
import { GeneratorPanel } from "./Generator";
import { useTokenCount } from "../useTokenCount";

type EntryEditorProps = {
  entry: LoreEntry;
  entries: LoreEntry[];
  categories: LoreCategory[];
  storyId: string;
  busy: boolean;
  onPatch: (entryId: string, input: LoreEntryInput) => Promise<void>;
  onClose: () => void;
  model: { connectionId: string | null; modelId: string };
  docked: boolean;
  onToggleDock: () => void;
  onImageChanged: () => void;
  registerFlush?: (fn: (() => void) | null) => void;
};

function inputFor(entry: LoreEntry): LoreEntryInput {
  const { id, position, createdAt, updatedAt, imageUpdatedAt, ...input } = entry;
  return input;
}

const IMAGE_MAX_SIDE = 768;
// Re-encoding shrinks large photos and drops their metadata before upload.
async function imageDataUrl(file: File) {
  const bitmap = await createImageBitmap(file), scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/webp", 0.85);
}

function EntryImage({ storyId, entry, busy, onChanged }: { storyId: string; entry: LoreEntry; busy: boolean; onChanged: () => void }) {
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const activeEntryId = useRef(entry.id);
  activeEntryId.current = entry.id;
  useEffect(() => { setError(""); }, [entry.id]);
  const url = `/api/stories/${storyId}/lorebook/entries/${entry.id}/image`;
  const send = async (init: RequestInit) => {
    const targetId = entry.id;
    setPending(true); setError("");
    try { const response = await fetch(url, { ...init, headers: { "content-type": "application/json" } }); if (!response.ok) throw new Error((await response.json()).error || "Could not update image"); onChanged(); }
    catch (cause) { if (activeEntryId.current === targetId) setError(cause instanceof Error ? cause.message : "Could not update image"); }
    finally { if (activeEntryId.current === targetId) setPending(false); }
  };
  const choose = async (file: File | undefined) => { if (!file) return; try { await send({ method: "PUT", body: JSON.stringify({ dataUrl: await imageDataUrl(file) }) }); } catch { setError("That file could not be read as an image"); } };
  return <section className="lorebook-entry-image">
    {entry.imageUpdatedAt ? <img src={`${url}?v=${entry.imageUpdatedAt}`} alt={`${entry.name}`} /> : <div className="lorebook-entry-image-empty" aria-hidden="true"><ImagePlus /></div>}
    <div className="lorebook-entry-image-actions">
      <label className="lorebook-secondary-button"><ImagePlus /> {entry.imageUpdatedAt ? "Replace image" : "Add image"}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" aria-label="Choose entry image" disabled={busy || pending} onChange={(event) => { void choose(event.target.files?.[0]); event.target.value = ""; }} /></label>
      {entry.imageUpdatedAt && <button type="button" className="lorebook-secondary-button" disabled={busy || pending} onClick={() => void send({ method: "DELETE" })}><Trash2 /> Remove</button>}
      {error && <p className="lorebook-error" role="alert">{error}</p>}
    </div>
    <p>Sent as a visual reference when this entry is included in context and the selected model supports image input.</p>
  </section>;
}

export function EntryEditor({ entry, entries, categories, storyId, busy, onPatch, onClose, model, docked, onToggleDock, onImageChanged, registerFlush }: EntryEditorProps) {
  const [draft, setDraft] = useState<LoreEntryInput>(() => inputFor(entry));
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"entry" | "conditions">("entry");
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const tokens = useTokenCount(draft.text, model);
  const lastEntryRef = useRef({ id: entry.id, serialized: JSON.stringify(inputFor(entry)) });
  const lastSubmittedRef = useRef({ id: entry.id, serialized: JSON.stringify(inputFor(entry)) });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onPatchRef = useRef(onPatch);
  onPatchRef.current = onPatch;

  useEffect(() => {
    const incoming = inputFor(entry), incomingSerialized = JSON.stringify(incoming);
    if (lastEntryRef.current.id !== entry.id) {
      lastEntryRef.current = { id: entry.id, serialized: incomingSerialized };
      lastSubmittedRef.current = { id: entry.id, serialized: incomingSerialized };
      setDraft(incoming);
      setKey("");
      setEditingKey(null);
      setError("");
      setTab("entry");
      setGeneratorOpen(false);
      return;
    }
    if (incomingSerialized !== lastEntryRef.current.serialized) {
      const localUnmodified = JSON.stringify(draftRef.current) === lastEntryRef.current.serialized || JSON.stringify(draftRef.current) === lastSubmittedRef.current.serialized;
      lastEntryRef.current = { id: entry.id, serialized: incomingSerialized };
      if (localUnmodified) {
        lastSubmittedRef.current = { id: entry.id, serialized: incomingSerialized };
        setDraft(incoming);
      }
    }
  }, [entry]);

  const commit = (next: LoreEntryInput) => {
    const targetId = entry.id;
    const serialized = JSON.stringify(next);
    setDraft(next);
    setError("");
    lastSubmittedRef.current = { id: targetId, serialized };
    void onPatchRef.current(targetId, next).catch((cause: unknown) => {
      if (lastSubmittedRef.current.id === targetId && lastSubmittedRef.current.serialized === serialized) {
        lastSubmittedRef.current = { ...lastEntryRef.current };
      }
      setError(cause instanceof Error ? cause.message : "Could not update entry");
    });
  };
  const commitIfChanged = () => {
    const current = draftRef.current;
    const serialized = JSON.stringify(current);
    if (lastSubmittedRef.current.id === entry.id && serialized === lastSubmittedRef.current.serialized) return;
    if (lastEntryRef.current.id === entry.id && serialized === lastEntryRef.current.serialized) return;
    commit(current);
  };
  const flushRef = useRef(commitIfChanged);
  flushRef.current = commitIfChanged;
  useEffect(() => {
    registerFlush?.(() => flushRef.current());
    return () => registerFlush?.(null);
  }, [registerFlush]);
  const update = (key: keyof LoreEntryInput, value: LoreEntryInput[keyof LoreEntryInput]) => setDraft((current) => ({ ...current, [key]: value }));
  const addKey = () => {
    const value = key.trim();
    if (editingKey) {
      const previous = editingKey;
      setEditingKey(null);
      setKey("");
      if (!value || value === previous) {
        if (!value) commit({ ...draft, keys: draft.keys.filter((item) => item !== previous) });
        return;
      }
      if (!draft.keys.includes(value)) commit({ ...draft, keys: draft.keys.map((item) => item === previous ? value : item) });
      return;
    }
    if (!value || draft.keys.includes(value)) return;
    commit({ ...draft, keys: [...draft.keys, value] });
    setKey("");
  };

  return (
    <section className={`lorebook-entry-editor${draft.hidden ? " hidden" : ""}`}>
      <header className="lorebook-editor-header">
        <div className="lorebook-title-field">
          <input aria-label="Display name" value={draft.name} onChange={(event) => update("name", event.target.value)} onBlur={commitIfChanged} />
        </div>
        <div className="lorebook-editor-actions">
          <button aria-label={draft.hidden ? "Reveal entry" : "Hide entry"} title={draft.hidden ? "Reveal entry" : "Hide entry"} disabled={busy} onClick={() => commit({ ...draft, hidden: !draft.hidden })}>{draft.hidden ? <Eye /> : <EyeOff />}</button>
          <button className="lorebook-state-button" aria-label="Entry enabled" aria-pressed={draft.enabled} disabled={busy} onClick={() => commit({ ...draft, enabled: !draft.enabled })}>{draft.enabled ? <Check /> : <X />} {draft.enabled ? "Enabled" : "Disabled"}</button>
          <button className="lorebook-back" aria-label="Back to Lorebook list" onClick={onClose}><ArrowLeft /></button>
        </div>
      </header>
      {error && <p className="lorebook-error" role="alert">{error}</p>}
      {draft.hidden ? <button className="lorebook-primary-button" disabled={busy} onClick={() => commit({ ...draft, hidden: false })}><Eye /> Reveal Entry</button> : <>
        <nav className="lorebook-editor-tabs" aria-label="Entry editor sections">
          <button aria-pressed={tab === "entry"} className={tab === "entry" ? "selected" : ""} onClick={() => setTab("entry")}>Entry</button>
          <button aria-pressed={tab === "conditions"} className={tab === "conditions" ? "selected" : ""} onClick={() => setTab("conditions")}>Advanced Conditions</button>
          <button className="lorebook-dock" aria-pressed={docked} onClick={onToggleDock}><PanelsTopLeft /> {docked ? "Restore dialog" : "Dock active tab to side"}</button>
        </nav>
        {tab === "entry" ? <div className="lorebook-entry-content">
          <EntryImage key={entry.id} storyId={storyId} entry={entry} busy={busy} onChanged={onImageChanged} />
          <section className="lorebook-entry-text">
            <div className="lorebook-section-head">
              <h3><label htmlFor={`lore-text-${entry.id}`}>Entry Text</label></h3>
              <button className="lorebook-generator-toggle" aria-expanded={generatorOpen} aria-controls={`lore-generator-${entry.id}`} onClick={() => setGeneratorOpen((open) => !open)}><Lightbulb /> Generator <ChevronDown /></button>
            </div>
            <p className="lorebook-hint">The following text will be referenced when the Keys are activated.</p>
            {generatorOpen && <div id={`lore-generator-${entry.id}`} className="lorebook-generator-panel"><GeneratorPanel storyId={storyId} currentText={draft.text} onOutput={(text) => commit({ ...draft, text })} /></div>}
            <div className="lorebook-text-input">
              <textarea id={`lore-text-${entry.id}`} aria-label="Entry text" placeholder="Type information about the entry here." value={draft.text} onChange={(event) => update("text", event.target.value)} onBlur={commitIfChanged} />
              <output>{tokens.count.toLocaleString()} {tokens.accuracy === "estimated" ? "estimated tokens" : "Tokens"}</output>
            </div>
          </section>
          <section className="lorebook-keys">
            <div className="lorebook-section-head">
              <div><h3>Activation Keys <CircleHelp aria-label="Activation keys trigger this entry when found in recent story text" /></h3><p className="lorebook-hint">Activates the entry when found within the recent story.</p></div>
              <button className="lorebook-state-button" aria-label="Always On" aria-pressed={draft.alwaysOn} disabled={busy} onClick={() => commit({ ...draft, alwaysOn: !draft.alwaysOn })}>{draft.alwaysOn ? <Check /> : <X />} Always On</button>
            </div>
            <div className="lorebook-key-box">
              <div className="lorebook-key-input"><input aria-label="Add activation key" placeholder="Type a key here and hit enter to save it" value={key} onChange={(event) => setKey(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addKey(); } }} /><button aria-label="Add activation key" disabled={busy} onClick={addKey}><Plus /></button></div>
              <div className="lorebook-key-head"><span>Keys</span><span>Select a key to edit it</span></div>
              <div className="lorebook-key-chips">{draft.keys.length ? draft.keys.map((value) => <span key={value} className={`lorebook-key-chip${editingKey === value ? " editing" : ""}`}><button type="button" disabled={busy} aria-label={`Edit activation key ${value}`} onClick={() => { setEditingKey(value); setKey(value); }}>{value}</button><button type="button" className="lorebook-key-chip-remove" disabled={busy} aria-label={`Remove activation key ${value}`} onClick={() => { if (editingKey === value) { setEditingKey(null); setKey(""); } commit({ ...draft, keys: draft.keys.filter((item) => item !== value) }); }}><X aria-hidden="true" /></button></span>) : <p>No Keys set.</p>}</div>
            </div>
          </section>
          <label className="lorebook-field lorebook-entry-category"><span>Category</span><select aria-label="Entry category" value={draft.categoryId ?? ""} disabled={busy} onChange={(event) => commit({ ...draft, categoryId: event.target.value || null })}><option value="">No Category</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
          <label className="lorebook-field lorebook-entry-category lorebook-entry-order"><span>Context Order</span><p className="lorebook-hint">Lower numbers come first in the context. Entries with the same number keep their lorebook order; entries left empty go after every number.</p><input type="number" aria-label="Context order" min={1} max={999} step={1} placeholder="None" value={draft.contextOrder ?? ""} disabled={busy} onChange={(event) => update("contextOrder", event.target.value === "" ? null : Math.min(999, Math.max(1, Math.trunc(Number(event.target.value)) || 1)))} onBlur={() => { if ((draft.contextOrder ?? null) !== (entry.contextOrder ?? null)) commit(draft); }} /></label>
        </div> : <ConditionsEditor conditions={draft.conditions} entries={entries.filter((item) => item.id !== entry.id)} onChange={(conditions) => commit({ ...draft, conditions })} />}
      </>}
    </section>
  );
}
