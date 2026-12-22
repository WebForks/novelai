"use client";

import { useEffect, useRef, useState } from "react";
import type { LoreCategory, LoreCategoryInput } from "@/domain/models";
import { BiasGroupsEditor, PlacementEditor } from "./AdvancedEditors";

type CategoryEditorProps={category:LoreCategory;busy:boolean;onPatch:(categoryId:string,input:LoreCategoryInput)=>Promise<void>;onClose:()=>void;registerFlush?:(fn:(()=>void)|null)=>void};
function inputFor(category:LoreCategory):LoreCategoryInput{const{id,position,createdAt,updatedAt,...input}=category;return input}
export function CategoryEditor({category,busy,onPatch,onClose,registerFlush}:CategoryEditorProps){
 const[draft,setDraft]=useState<LoreCategoryInput>(()=>inputFor(category)),[error,setError]=useState(""),[tab,setTab]=useState<"category"|"defaults"|"subcontext">("category");
 const lastCategoryRef=useRef({id:category.id,serialized:JSON.stringify(inputFor(category))});
 const lastSubmittedRef=useRef({id:category.id,serialized:JSON.stringify(inputFor(category))});
 const draftRef=useRef(draft);
 draftRef.current=draft;
 const onPatchRef=useRef(onPatch);
 onPatchRef.current=onPatch;
 useEffect(()=>{
  const incoming=inputFor(category),incomingSerialized=JSON.stringify(incoming);
  if(lastCategoryRef.current.id!==category.id){
   lastCategoryRef.current={id:category.id,serialized:incomingSerialized};
   lastSubmittedRef.current={id:category.id,serialized:incomingSerialized};
   setDraft(incoming);setError("");setTab("category");
   return;
  }
  if(incomingSerialized!==lastCategoryRef.current.serialized){
   const localUnmodified=JSON.stringify(draftRef.current)===lastCategoryRef.current.serialized||JSON.stringify(draftRef.current)===lastSubmittedRef.current.serialized;
   lastCategoryRef.current={id:category.id,serialized:incomingSerialized};
   if(localUnmodified){
    lastSubmittedRef.current={id:category.id,serialized:incomingSerialized};
    setDraft(incoming);
   }
  }
 },[category]);
 const commit=(next:LoreCategoryInput)=>{
  const targetId=category.id,serialized=JSON.stringify(next);
  setDraft(next);setError("");
  lastSubmittedRef.current={id:targetId,serialized};
  void onPatchRef.current(targetId,next).catch((cause:unknown)=>{
   if(lastSubmittedRef.current.id===targetId&&lastSubmittedRef.current.serialized===serialized)lastSubmittedRef.current={...lastCategoryRef.current};
   setError(cause instanceof Error?cause.message:"Could not update category");
  });
 };
 const commitIfChanged=()=>{
  const current=draftRef.current,serialized=JSON.stringify(current);
  if(lastSubmittedRef.current.id===category.id&&serialized===lastSubmittedRef.current.serialized)return;
  if(lastCategoryRef.current.id===category.id&&serialized===lastCategoryRef.current.serialized)return;
  commit(current);
 };
 const flushRef=useRef(commitIfChanged);
 flushRef.current=commitIfChanged;
 useEffect(()=>{
  registerFlush?.(()=>flushRef.current());
  return()=>registerFlush?.(null);
 },[registerFlush]);
 return <section className="lorebook-category-editor">
  <header className="lorebook-editor-header"><div><p>Category</p><input aria-label="Category name" value={draft.name} onChange={(event)=>setDraft({...draft,name:event.target.value})} onBlur={commitIfChanged}/></div><button className="lorebook-back" aria-label="Back to Lorebook list" onClick={onClose}>← <span>Back</span></button></header>
  {error&&<p className="lorebook-error" role="alert">{error}</p>}
  <nav className="lorebook-editor-tabs" aria-label="Category editor sections"><button className={tab==="category"?"selected":""} onClick={()=>setTab("category")}>Category</button><button className={tab==="defaults"?"selected":""} onClick={()=>setTab("defaults")}>Entry Defaults</button><button className={tab==="subcontext"?"selected":""} onClick={()=>setTab("subcontext")}>Subcontext</button></nav>
  {tab==="category"&&<><div className="lorebook-switch-row"><label><input type="checkbox" checked={draft.enabled} disabled={busy} onChange={(event)=>commit({...draft,enabled:event.target.checked})}/> Enabled</label><label><input type="checkbox" checked={draft.useCategoryDefaults} disabled={busy} onChange={(event)=>commit({...draft,useCategoryDefaults:event.target.checked})}/> Use category defaults</label><label><input type="checkbox" checked={draft.createSubcontext} disabled={busy} onChange={(event)=>commit({...draft,createSubcontext:event.target.checked})}/> Create subcontext</label></div><label className="lorebook-field"><span>Lorebook Entry Header</span><span className="lorebook-hint">Placed above every active entry in this category.</span><textarea aria-label="Lorebook Entry Header" value={draft.entryHeader} onChange={(event)=>setDraft({...draft,entryHeader:event.target.value})} onBlur={commitIfChanged}/></label></>}
  {tab==="defaults"&&<><PlacementEditor value={draft.defaultPlacement} onChange={(defaultPlacement)=>commit({...draft,defaultPlacement})}/><BiasGroupsEditor value={draft.categoryBiasGroups} onChange={(categoryBiasGroups)=>commit({...draft,categoryBiasGroups})}/></>}
  {tab==="subcontext"&&<><p className="lorebook-hint">Active entries are assembled together before the category is inserted.</p><PlacementEditor value={draft.subcontextPlacement} onChange={(subcontextPlacement)=>commit({...draft,subcontextPlacement})}/></>}
 </section>
}
