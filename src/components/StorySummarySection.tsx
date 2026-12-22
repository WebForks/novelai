"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { SummarySettings } from "@/domain/models";

type Status={enabled:boolean;running:boolean;pending:number;total:number;error:string|null;entryId:string|null};
type ModelOption={value:string;label:string};
const DEFAULTS:SummarySettings={enabled:false,sizePercent:20,model:null};

export function StorySummarySection({storyId,storyRevision,value,models,onChange,onOpenLorebook}:{storyId:string;storyRevision:number;value:Partial<SummarySettings>|undefined;models:ModelOption[];onChange:(settings:SummarySettings)=>void;onOpenLorebook:(entryId?:string)=>void}){
  const settings={...DEFAULTS,...value},[status,setStatus]=useState<Status|null>(null),[size,setSize]=useState(settings.sizePercent),[error,setError]=useState(""),[submitting,setSubmitting]=useState(false);
  const statusSeq=useRef(0),loadAbort=useRef<AbortController|null>(null);
  useEffect(()=>setSize(settings.sizePercent),[settings.sizePercent]);
  useEffect(()=>()=>{statusSeq.current+=1;loadAbort.current?.abort()},[storyId]);
  const load=useCallback(async()=>{const seq=++statusSeq.current;loadAbort.current?.abort();const controller=new AbortController();loadAbort.current=controller;const response=await fetch(`/api/stories/${storyId}/summary`,{cache:"no-store",signal:controller.signal});if(response.ok){const next=await response.json() as Status;if(seq===statusSeq.current)setStatus(next)}},[storyId]);
  useEffect(()=>{void load().catch(()=>undefined)},[load,storyRevision,settings.enabled]);
  const busy=Boolean(status?.running||(!status?.error&&(status?.pending??0)>0));
  useEffect(()=>{if(!busy)return;const timer=setInterval(()=>void load().catch(()=>undefined),2000);return()=>clearInterval(timer)},[busy,load]);
  const update=(patch:Partial<SummarySettings>)=>onChange({...settings,...patch});
  const commitSize=()=>{if(size!==settings.sizePercent)update({sizePercent:size})};
  const resummarize=async()=>{if(submitting)return;const seq=++statusSeq.current;loadAbort.current?.abort();setSubmitting(true);setError("");try{const response=await fetch(`/api/stories/${storyId}/summary`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"resummarize"})});if(!response.ok){const body=await response.json().catch(()=>({})) as {error?:string};setError(body.error||"Could not restart summaries");return}const next=await response.json() as Status;if(seq===statusSeq.current)setStatus(next)}catch(cause){setError(cause instanceof Error?cause.message:"Could not restart summaries")}finally{setSubmitting(false)}};
  const modelValue=settings.model?`${settings.model.connectionId??"demo"}:${settings.model.modelId}`:"";
  const done=status?Math.max(0,status.total-status.pending):0;
  return <section className="nai-section">
    <div className="nai-section-head"><strong>Story Summary</strong>{status?.entryId&&<button className="nai-link" onClick={()=>onOpenLorebook(status.entryId??undefined)}>Open in Lorebook <ExternalLink/></button>}</div>
    <p className="nai-hint">When you start a new paragraph, the one before it is summarized into the Story Summary lorebook entry.</p>
    <label className="nai-check"><input type="checkbox" checked={settings.enabled} onChange={(event)=>update({enabled:event.target.checked})}/><span>Summarize paragraphs automatically</span></label>
    {settings.enabled&&<>
      <div className="nai-slider"><div className="nai-slider-head"><span>Summary size: <b>{size}%</b></span><span className="nai-slider-default">of each paragraph</span></div><p className="nai-hint">Lower is more compressed. Applies to new summaries; use Re-summarize to redo existing ones.</p><input aria-label="Summary size" className="thick-slide" type="range" min={5} max={60} step={5} value={size} onChange={(event)=>setSize(Number(event.target.value))} onPointerUp={commitSize} onPointerCancel={commitSize} onKeyUp={commitSize} onBlur={commitSize}/></div>
      <label className="nai-field"><span className="nai-field-label">Summary model</span><select aria-label="Summary model" value={modelValue} onChange={(event)=>{const [connectionId,...parts]=event.target.value.split(":"),modelId=parts.join(":");update({model:modelId?{connectionId:connectionId==="demo"?null:connectionId,modelId}:null})}}><option value="">Same as story</option>{models.map((model)=><option key={model.value} value={model.value}>{model.label}</option>)}</select></label>
      <p className="nai-hint" role="status">{status?.error?<span className="danger">{status.error}</span>:busy?`Summarizing… ${done} of ${status?.total??0} paragraphs done`:status?`${status.total} paragraph${status.total===1?"":"s"} summarized`:"Loading…"}</p>
      <button className="nai-btn-chip" disabled={busy||submitting} onClick={()=>void resummarize()}>Re-summarize all</button>
      {error&&<p className="nai-hint danger" role="alert">{error}</p>}
    </>}
  </section>;
}
