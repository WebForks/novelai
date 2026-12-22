// @refresh reset
// Remount after edits so Fast Refresh never reuses incompatible hook state.
"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState } from "react";
import type { ModelRef } from "@/domain/ai";

type Result={text:string;tokens?:number[];count:number;characters:number;accuracy:"exact"|"estimated";tokenizerId:string};
type Props={open:boolean;onOpenChange:(open:boolean)=>void;initialText:string;model:ModelRef};
function parseIds(value:string){if(!value.trim())return[];const parts=value.trim().split(/[\s,]+/);if(parts.some((part)=>!/^\d+$/.test(part)))throw new Error("Enter nonnegative integer token IDs separated by spaces or commas.");return parts.map(Number)}

export function TokenizerDialog({open,onOpenChange,initialText,model}:Props){
 const [inputMode,setInputMode]=useState<"text"|"ids">("text"),[outputMode,setOutputMode]=useState<"text"|"ids">("text"),[text,setText]=useState(initialText),[ids,setIds]=useState(""),[result,setResult]=useState<Result|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(false);const requestId=useRef(0);
 useEffect(()=>{if(open){setText(initialText);setInputMode("text");setOutputMode("text");setResult(null);setError("")}},[open,initialText]);
 useEffect(()=>{if(!open)return;const current=++requestId.current,controller=new AbortController(),timer=setTimeout(async()=>{setLoading(true);setError("");try{const body=inputMode==="text"?{text,model,details:true}:{tokens:parseIds(ids),model},response=await fetch("/api/ai/tokenize",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal:controller.signal}),value=await response.json();if(!response.ok)throw new Error(value.error??"Tokenization failed");if(current===requestId.current){setResult(value);if(!value.tokens)setOutputMode("text")}}catch(cause){if(!controller.signal.aborted&&current===requestId.current)setError(cause instanceof Error?cause.message:"Tokenization failed")}finally{if(current===requestId.current)setLoading(false)}},200);return()=>{clearTimeout(timer);controller.abort()}},[open,inputMode,text,ids,model.connectionId,model.modelId]);
 const exact=result?.accuracy==="exact",switchToIds=()=>{if(!exact)return;setIds(result?.tokens?.join(" ")??"");setInputMode("ids")};
 return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="action-dialog-overlay"/><Dialog.Content className="tokenizer-dialog" aria-describedby={undefined}><header><div><Dialog.Title>Tokenizer</Dialog.Title><p>{result?.tokenizerId??"Resolving tokenizer"} · {result?.accuracy??"checking"}</p></div><Dialog.Close aria-label="Close tokenizer">×</Dialog.Close></header>
  <div className="tokenizer-tabs" role="tablist" aria-label="Tokenizer input"><button className={inputMode==="text"?"active":""} onClick={()=>setInputMode("text")}>Text Input</button><button className={inputMode==="ids"?"active":""} disabled={!exact} onClick={switchToIds}>ID Input</button></div>
  {!exact&&result&&<p className="tokenizer-note">Exact token IDs are unavailable for this model.</p>}
  {inputMode==="text"?<textarea aria-label="Tokenizer text input" value={text} onChange={(event)=>setText(event.target.value)} maxLength={2_000_000}/>:<textarea aria-label="Tokenizer ID input" value={ids} onChange={(event)=>setIds(event.target.value)} placeholder="123, 456, 789"/>}
  {error&&<p className="settings-error" role="alert">{error}</p>}
  <div className="tokenizer-summary"><span><strong>{loading?"…":result?.count??0}</strong> tokens</span><span><strong>{result?.characters??(inputMode==="text"?text.length:0)}</strong> characters</span><span>{result?.accuracy==="estimated"?"Estimated count":"Exact count"}</span></div>
  <div className="tokenizer-tabs" role="tablist" aria-label="Tokenizer output"><button className={outputMode==="text"?"active":""} onClick={()=>setOutputMode("text")}>Text</button><button className={outputMode==="ids"?"active":""} disabled={!result?.tokens} onClick={()=>setOutputMode("ids")}>Token IDs</button></div>
  <pre className="tokenizer-output">{outputMode==="text"?(result?.text??text):(result?.tokens?.join(" ")??"Exact token IDs are unavailable for this model.")}</pre>
 </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
