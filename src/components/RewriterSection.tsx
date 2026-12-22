"use client";

import { v4 as uuidv4 } from "uuid";
import { useState } from "react";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import type { RewriteAction, RewriteLevel } from "@/domain/models";
import { WORDS_PLACEHOLDER } from "@/lib/rewrite/actions";

// Text fields keep a local draft and save on blur, like the other sidebar fields; a blank label falls back to the saved one.
// The draft resets whenever the saved value changes, such as after Reset to Defaults.
function useDraft(value:string){
  const [draft,setDraft]=useState(value),[saved,setSaved]=useState(value);
  if(saved!==value){setSaved(value);setDraft(value)}
  return[draft,setDraft] as const;
}
function DraftInput({label,value,onCommit}:{label:string;value:string;onCommit:(value:string)=>void}){
  const [draft,setDraft]=useDraft(value);
  return <input aria-label={label} value={draft} maxLength={80} onChange={(event)=>setDraft(event.target.value)} onBlur={()=>{const next=draft.trim();if(!next)setDraft(value);else if(next!==value)onCommit(next)}}/>;
}
function DraftPrompt({label,value,onCommit}:{label:string;value:string;onCommit:(value:string)=>void}){
  const [draft,setDraft]=useDraft(value);
  return <textarea aria-label={label} value={draft} maxLength={10_000} onChange={(event)=>setDraft(event.target.value)} onBlur={()=>{if(draft!==value)onCommit(draft)}}/>;
}

export function RewriterSection({actions,customized,onChange}:{actions:RewriteAction[];customized:boolean;onChange:(actions:RewriteAction[]|null)=>void}){
  const updateAction=(id:string,patch:Partial<RewriteAction>)=>onChange(actions.map((action)=>action.id===id?{...action,...patch}:action));
  const updateLevel=(action:RewriteAction,id:string,patch:Partial<RewriteLevel>)=>updateAction(action.id,{levels:action.levels.map((level)=>level.id===id?{...level,...patch}:level)});
  const addAction=()=>onChange([...actions,{id:uuidv4(),label:"New action",levels:[{id:uuidv4(),label:"Default",prompt:`You edit story prose. Rewrite the passage of ${WORDS_PLACEHOLDER} words.\n\nReply with the rewritten passage only: no preface, notes, headings, or quotation marks around it.`}]}]);
  return <div className="rewriter-settings">
    {actions.map((action)=><section key={action.id} className="rewriter-action">
      <div className="rewriter-action-head"><DraftInput label="Action name" value={action.label} onCommit={(label)=>updateAction(action.id,{label})}/><button type="button" className="nai-icon" aria-label={`Remove ${action.label}`} disabled={actions.length<=1} onClick={()=>onChange(actions.filter((item)=>item.id!==action.id))}><Trash2/></button></div>
      <ol>{action.levels.map((level,index)=><li key={level.id}>
        <div className="rewriter-level-head"><span className="nai-group-label">{index+1}.</span><DraftInput label={`${action.label} level name`} value={level.label} onCommit={(label)=>updateLevel(action,level.id,{label})}/><button type="button" className="nai-icon" aria-label={`Remove ${level.label}`} disabled={action.levels.length<=1} onClick={()=>updateAction(action.id,{levels:action.levels.filter((item)=>item.id!==level.id)})}><Trash2/></button></div>
        <DraftPrompt label={`${action.label}: ${level.label} prompt`} value={level.prompt} onCommit={(prompt)=>updateLevel(action,level.id,{prompt})}/>
      </li>)}</ol>
      <button type="button" className="nai-btn-chip" disabled={action.levels.length>=12} onClick={()=>updateAction(action.id,{levels:[...action.levels,{id:uuidv4(),label:`Level ${action.levels.length+1}`,prompt:action.levels.at(-1)?.prompt??""}]})}><Plus/> Add Level</button>
    </section>)}
    <div className="nai-split">
      <button type="button" className="nai-btn-chip" disabled={actions.length>=24} onClick={addAction}><Plus/> Add Action</button>
      <button type="button" className="nai-btn-chip" disabled={!customized} onClick={()=>onChange(null)}><RotateCcw/> Reset to Defaults</button>
    </div>
  </div>;
}
