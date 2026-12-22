"use client";

import { useEffect, useState } from "react";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import type { BranchNote } from "@/lib/tools/calls";

// A null replacement deletes the note.
export type ChangeNote=(note:BranchNote,replacement:string|null)=>Promise<void>;
export type AddNote=(text:string)=>Promise<void>;
const noteKey=(note:BranchNote)=>`${note.nodeId}:${note.eventIndex}`;

const failure=(cause:unknown,action:string)=>cause instanceof Error&&cause.message==="REVISION_CONFLICT"?`The story changed in another tab. Reload to ${action} notes.`:`Could not ${action} the note.`;

// The private notes sent with the next reply, each of which can be edited or deleted, and a box to add one of your own.
export function PrivateNoteList({notes,onChange,onAdd}:{notes:BranchNote[];onChange:ChangeNote;onAdd:AddNote}){
  const [editing,setEditing]=useState<{key:string;draft:string}|null>(null),[busy,setBusy]=useState<string|null>(null),[error,setError]=useState("");
  const change=(note:BranchNote,replacement:string|null)=>{
    const action=replacement===null?"delete":"edit";setBusy(noteKey(note));setError("");
    onChange(note,replacement).then(()=>{if(replacement!==null)setEditing(null)},(cause)=>setError(failure(cause,action))).finally(()=>setBusy(null));
  };
  return <>
    {notes.length?<ol>{notes.map((note)=>{
      const key=noteKey(note),draft=editing?.key===key?editing.draft:null;
      if(draft===null)return <li key={key}><span>{note.text}</span><span className="tool-note-actions">
        <button type="button" className="nai-icon" aria-label="Edit note" title="Edit note. The change is made in the reply that wrote it, so other branches from that reply get it too." disabled={busy===key} onClick={()=>{setError("");setEditing({key,draft:note.text})}}><Pencil/></button>
        <button type="button" className="nai-icon" aria-label="Delete note" title="Delete note. It is removed from the reply that wrote it, so other branches from that reply lose it too." disabled={busy===key} onClick={()=>change(note,null)}><Trash2/></button>
      </span></li>;
      const replacement=draft.trim();
      return <li key={key} className="editing"><form onSubmit={(event)=>{event.preventDefault();if(busy===key)return;if(replacement===note.text)setEditing(null);else if(replacement)change(note,replacement)}}>
        {/* Escape stays here, so it cancels the edit and does not also stop a reply that is being written. */}
        <textarea aria-label="Note text" rows={3} autoFocus value={draft} onChange={(event)=>setEditing({key,draft:event.target.value})} onKeyDown={(event)=>{if(event.key==="Escape"){event.preventDefault();event.stopPropagation();event.nativeEvent.stopImmediatePropagation();setEditing(null)}else if(event.key==="Enter"&&(event.ctrlKey||event.metaKey)){event.preventDefault();event.currentTarget.form?.requestSubmit()}}}/>
        <div className="action-dialog-actions"><button type="button" className="action-dialog-cancel" onClick={()=>setEditing(null)}>Cancel</button><button type="submit" className="action-dialog-confirm" disabled={busy===key||!replacement}>{busy===key?"Saving…":"Save"}</button></div>
      </form></li>;
    })}</ol>:<p className="nai-hint">No notes yet.</p>}
    {error&&<p className="nai-hint danger" role="alert">{error}</p>}
    <NewNote onAdd={onAdd}/>
  </>;
}

// A note the reader writes is kept like one the AI wrote: it is sent with every reply after it on this branch.
function NewNote({onAdd}:{onAdd:AddNote}){
  const [draft,setDraft]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  if(draft===null)return <button type="button" className="tool-note-add" onClick={()=>{setError("");setDraft("")}}><Plus/> Add note</button>;
  const text=draft.trim();
  return <form className="tool-note-new" onSubmit={(event)=>{event.preventDefault();if(busy||!text)return;setBusy(true);setError("");onAdd(text).then(()=>setDraft(null),(cause)=>setError(failure(cause,"add"))).finally(()=>setBusy(false))}}>
    {/* Escape stays here, so it cancels the note and does not also stop a reply that is being written. */}
    <textarea aria-label="New note" rows={3} autoFocus placeholder="Something the AI should keep in mind but not reveal yet" value={draft} onChange={(event)=>setDraft(event.target.value)} onKeyDown={(event)=>{if(event.key==="Escape"){event.preventDefault();event.stopPropagation();event.nativeEvent.stopImmediatePropagation();setDraft(null)}else if(event.key==="Enter"&&(event.ctrlKey||event.metaKey)){event.preventDefault();event.currentTarget.form?.requestSubmit()}}}/>
    {error&&<p className="nai-hint danger" role="alert">{error}</p>}
    <div className="action-dialog-actions"><button type="button" className="action-dialog-cancel" onClick={()=>setDraft(null)}>Cancel</button><button type="submit" className="action-dialog-confirm" disabled={busy||!text}>{busy?"Adding…":"Add"}</button></div>
  </form>;
}

// How long a new private note stays up. Pointing at it holds it, and shows all of a long note.
const SHOWN_MS=8_000;

export function NoteToasts({notes,onDismiss}:{notes:BranchNote[];onDismiss:(note:BranchNote)=>void}){
  return <div className="note-toasts" role="status">{notes.map((note)=><NoteToast key={noteKey(note)} note={note} onDismiss={onDismiss}/>)}</div>;
}

function NoteToast({note,onDismiss}:{note:BranchNote;onDismiss:(note:BranchNote)=>void}){
  const [held,setHeld]=useState(false);
  useEffect(()=>{if(held)return;const timer=setTimeout(()=>onDismiss(note),SHOWN_MS);return()=>clearTimeout(timer)},[held,note,onDismiss]);
  return <div className="note-toast" onPointerEnter={()=>setHeld(true)} onPointerLeave={()=>setHeld(false)}>
    <strong>Private note added</strong><p>{note.text}</p>
    <button type="button" aria-label="Dismiss note" title="Dismiss" onClick={()=>onDismiss(note)}><X/></button>
  </div>;
}
