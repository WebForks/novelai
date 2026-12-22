"use client";
import { useEffect, useState } from "react";
import type { ModelRef } from "@/domain/ai";
import type { TokenCount } from "@/lib/ai/tokenizer";

const EMPTY:TokenCount={count:0,accuracy:"exact",tokenizerId:"none"};
export function useTokenCount(text:string,model:ModelRef={connectionId:null,modelId:"demo"}):TokenCount{
 const [count,setCount]=useState<TokenCount>(EMPTY);
 useEffect(()=>{if(!text){setCount(EMPTY);return}const controller=new AbortController(),timer=setTimeout(()=>{void fetch("/api/ai/tokenize",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({text,model}),signal:controller.signal}).then(async(response)=>{const body=await response.json();if(response.ok)setCount(body as TokenCount);else throw new Error(body.error)}).catch(()=>{if(!controller.signal.aborted)setCount({count:Math.ceil(text.length/4),accuracy:"estimated",tokenizerId:"character-estimate"})})},250);return()=>{clearTimeout(timer);controller.abort()}},[text,model.connectionId,model.modelId]);
 return count;
}
