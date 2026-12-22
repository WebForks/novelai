"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { RewriteAction } from "@/domain/models";
import { paragraphCount, readRewriteResponse, wordCount } from "@/lib/rewrite/actions";

type Result={status:"loading";done?:number;total?:number}|{status:"done";text:string;truncated:boolean}|{status:"error";error:string};

export function RewriteDialog({storyId,text,actions,onApply,onClose}:{storyId:string;text:string;actions:RewriteAction[];onApply:(text:string)=>string|null;onClose:()=>void}){
  const [actionId,setActionId]=useState<string|null>(null),[levelIndex,setLevelIndex]=useState(0),[results,setResults]=useState<Record<string,Result>>({}),[applyError,setApplyError]=useState("");
  const controllers=useRef(new Map<string,AbortController>());
  const action=actions.find((item)=>item.id===actionId)??null,level=action?.levels[Math.min(levelIndex,action.levels.length-1)]??null,key=action&&level?`${action.id}:${level.id}`:"",result=key?results[key]:undefined;
  // The editor mounts a fresh dialog per selection; results stay cached per level while it is open, so rotating between levels is instant.
  useEffect(()=>{const running=controllers.current;return()=>{for(const controller of running.values())controller.abort()}},[]);
  const run=async(actionKey:string,nextAction:RewriteAction,levelId:string)=>{
    controllers.current.get(actionKey)?.abort();
    const controller=new AbortController();controllers.current.set(actionKey,controller);
    setResults((current)=>({...current,[actionKey]:{status:"loading"}}));
    try{
      const response=await fetch(`/api/stories/${storyId}/rewrite`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({actionId:nextAction.id,levelId,text}),signal:controller.signal}),value=await readRewriteResponse(response,({done,total})=>{if(!controller.signal.aborted)setResults((current)=>({...current,[actionKey]:{status:"loading",done,total}}))});
      if(!response.ok||!value.text)throw new Error(value.error??"Rewrite failed");
      setResults((current)=>({...current,[actionKey]:{status:"done",text:value.text!,truncated:value.finishReason==="length"}}));
    }catch(cause){if(!controller.signal.aborted)setResults((current)=>({...current,[actionKey]:{status:"error",error:cause instanceof Error?cause.message:"Rewrite failed"}}))}
    finally{if(controllers.current.get(actionKey)===controller)controllers.current.delete(actionKey)}
  };
  const select=(nextAction:RewriteAction,index:number)=>{
    const nextLevel=nextAction.levels[index];if(!nextLevel)return;
    setActionId(nextAction.id);setLevelIndex(index);setApplyError("");
  };
  const rotate=(step:number)=>{if(!action)return;select(action,(levelIndex+step+action.levels.length)%action.levels.length)};
  const original=text,originalWords=wordCount(original),resultWords=result?.status==="done"?wordCount(result.text):0;
  const originalParagraphs=paragraphCount(original),resultParagraphs=result?.status==="done"?paragraphCount(result.text):0,paragraphs=(count:number)=>`${count.toLocaleString()} paragraph${count===1?"":"s"}`;
  const apply=()=>{if(result?.status!=="done")return;const error=onApply(result.text);if(error)setApplyError(error)};
  return <Dialog.Root open onOpenChange={(open)=>{if(!open)onClose()}}><Dialog.Portal><Dialog.Overlay className="action-dialog-overlay"/><Dialog.Content className="action-dialog rewrite-dialog" onKeyDown={(event)=>{if(action&&(event.key==="ArrowLeft"||event.key==="ArrowRight")&&!(event.target instanceof HTMLTextAreaElement)){event.preventDefault();rotate(event.key==="ArrowLeft"?-1:1)}}}>
    <Dialog.Title>Rewrite</Dialog.Title>
    <Dialog.Description>Choose an action and strength, then click Start to rewrite the selection. Customize these prompts under Advanced → Rewriter in the story sidebar.</Dialog.Description>
    <div className="rewrite-actions" role="group" aria-label="Rewrite actions">{actions.map((item)=><button key={item.id} type="button" className={item.id===actionId?"selected":""} onClick={()=>select(item,item.id===actionId?levelIndex:0)}>{item.label}</button>)}</div>
    {action&&level&&<div className="rewrite-levels" role="group" aria-label={`${action.label} strength`}>
      <button type="button" className="rewrite-rotate" aria-label="Previous strength" onClick={()=>rotate(-1)}><ChevronLeft/></button>
      {action.levels.map((item,index)=><button key={item.id} type="button" aria-pressed={index===levelIndex} className={index===levelIndex?"selected":""} onClick={()=>select(action,index)}>{item.label}</button>)}
      <button type="button" className="rewrite-rotate" aria-label="Next strength" onClick={()=>rotate(1)}><ChevronRight/></button>
    </div>}
    <div className="rewrite-panes">
      <section aria-label="Original passage"><h3>Original <small>{originalWords.toLocaleString()} words · {paragraphs(originalParagraphs)}</small></h3><div className="rewrite-text">{original}</div></section>
      {action&&level&&<section aria-label="Rewritten passage" aria-busy={result?.status==="loading"}>
        <h3>{action.label}: {level.label} {result?.status==="done"&&<><small>{resultWords.toLocaleString()} words{originalWords?` · ${Math.round(resultWords/originalWords*100)}%`:""} · {paragraphs(resultParagraphs)}</small><button type="button" className="nai-icon" aria-label="Regenerate" onClick={()=>void run(key,action,level.id)}><RefreshCw/></button></>}</h3>
        <div className="rewrite-text">{result?.status==="done"?result.text:result?.status==="error"?<span className="action-dialog-error" role="alert">{result.error}</span>:result?.status==="loading"?(result.total?`Rewriting in ${result.total} parts… ${result.done} done`:"Rewriting…"):`Choose a strength, then click Start ${action.label}.`}</div>
        {result?.status==="done"&&resultParagraphs!==originalParagraphs&&<p className="nai-hint">The rewrite has {paragraphs(resultParagraphs)} where the original has {originalParagraphs.toLocaleString()}. Regenerate to try again.</p>}
        {result?.status==="done"&&result.truncated&&<p className="nai-hint danger">The model hit its output limit, so this rewrite may be cut off.</p>}
      </section>}
    </div>
    {applyError&&<p className="action-dialog-error" role="alert">{applyError}</p>}
    <div className="action-dialog-actions"><button className="action-dialog-cancel" onClick={onClose}>Cancel</button>{action&&level&&result?.status!=="done"&&<button className="action-dialog-confirm" disabled={result?.status==="loading"} onClick={()=>void run(key,action,level.id)}>{result?.status==="loading"?"Rewriting…":`Start ${action.label}`}</button>}<button className="action-dialog-confirm" disabled={result?.status!=="done"} onClick={apply}>Replace selection</button></div>
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
