import { createHash } from "node:crypto";
import { cachedEncoding, countTokens } from "./encodings";
import { getConnectionSecret } from "@/db/repositories/ai-settings";
import { nativeEndpoint } from "@/domain/ai";
import { compileRequest } from "./provider";
import type { GenerationRequest, Model } from "./provider";

export type TokenCount={count:number;accuracy:"exact"|"estimated";tokenizerId:string};
export interface ModelTokenizer{encode(text:string,signal?:AbortSignal):Promise<number[]>;decode(tokens:number[],signal?:AbortSignal):Promise<string>;countText(text:string,signal?:AbortSignal):Promise<TokenCount>;countRequest(request:GenerationRequest,signal?:AbortSignal):Promise<TokenCount>;countImage(image:{name:string;url:string},signal?:AbortSignal):Promise<number>}
const KNOWN_ENCODINGS=new Set(["cl100k_base","o200k_base"]);
export function hasExactTokenIds(model:Model):boolean{
 if(model.backendKind==="demo")return true;
 return !model.estimatedTokenCounts&&KNOWN_ENCODINGS.has(String(model.profile.tokenizerId));
}
function localTokenizer(model:Model):Omit<ModelTokenizer,"countImage">|null{
 if(!KNOWN_ENCODINGS.has(model.tokenizerId))return null;
 const encoding=cachedEncoding(model.tokenizerId as "cl100k_base"|"o200k_base");
 return{async encode(text){return [...encoding.encode(text,[],[])]},async decode(tokens){return encoding.decode(tokens)},async countText(text){return{count:countTokens(encoding,text),accuracy:"exact",tokenizerId:model.tokenizerId}},async countRequest(request){const compiled=compileRequest(request),text=JSON.stringify(compiled.body.messages??request.messages);return{count:countTokens(encoding,text),accuracy:"exact",tokenizerId:model.tokenizerId}}};
}
async function nativeRequestCount(request:GenerationRequest,signal?:AbortSignal):Promise<TokenCount|null>{
 const model=request.model,connection=model.connectionId?getConnectionSecret(model.connectionId):null;
 if(!connection)throw new Error("TOKENIZER_UNAVAILABLE: Connection not found");
 const compiled=compileRequest(request),path=model.backendKind==="llamacpp"?"chat/completions/input_tokens":"tokenize";
 const timeout=AbortSignal.timeout(30_000),effectiveSignal=signal?AbortSignal.any([signal,timeout]):timeout;
 const init={method:"POST",signal:effectiveSignal,redirect:"error" as const,headers:{"content-type":"application/json",...(connection.apiKey?{Authorization:`Bearer ${connection.apiKey}`}:{})},body:JSON.stringify(model.backendKind==="vllm"?compiled.body:{...compiled.body,stream:undefined})};
 const primaryUrl=model.backendKind==="vllm"?nativeEndpoint(connection.baseUrl,path):`${connection.baseUrl.replace(/\/$/,"")}/${path}`;
 let response=await fetch(primaryUrl,init);
 // llama-swap routes backend-native operations through /upstream/<model>/; vLLM proxies may mount /tokenize under /v1/.
 if(model.backendKind==="llamacpp"&&response.status===404)response=await fetch(nativeEndpoint(connection.baseUrl,`upstream/${encodeURIComponent(model.id)}/v1/${path}`),init);
 else if(model.backendKind==="vllm"&&response.status===404){const fallbackUrl=`${connection.baseUrl.replace(/\/$/,"")}/${path}`;if(fallbackUrl!==primaryUrl)response=await fetch(fallbackUrl,init);}
 if(!response.ok)throw new Error(`Request tokenization returned HTTP ${response.status}`);
 const value:unknown=await response.json();
 if(value&&typeof value==="object"){
  const count="input_tokens" in value?value.input_tokens:"count" in value?value.count:"num_tokens" in value?value.num_tokens:"tokens" in value&&Array.isArray(value.tokens)?value.tokens.length:undefined;
  if(typeof count==="number")return{count,accuracy:"exact",tokenizerId:`${model.backendKind}:${model.id}`};
 }
 return null;
}
// Media-token costs per model and image bytes, so a lorebook image is measured once rather than on every send or context preview.
const imageCounts=new Map<string,number>();
const IMAGE_COUNT_CACHE_LIMIT=256;
// One image's tokens as the backend counts them, caption included: the same one-message request with and without it.
async function nativeImageCount(model:Model,image:{name:string;url:string},signal?:AbortSignal){
 if(model.backendKind!=="llamacpp"&&model.backendKind!=="vllm")throw new Error("IMAGE_TOKENIZATION_UNAVAILABLE: The selected backend could not count image input.");
 const key=`${model.connectionId}\0${model.id}\0${createHash("sha256").update(image.name).update("\0").update(image.url).digest("hex")}`,cached=imageCounts.get(key);if(cached!==undefined)return cached;
 const request=(images?:Array<{name:string;url:string}>):GenerationRequest=>({kind:"generation",model,messages:[{role:"user",content:"",...(images?{images}:{})}],settings:{}});
 const [without,withImage]=await Promise.all([nativeRequestCount(request(),signal),nativeRequestCount(request([image]),signal)]);
 if(!without||!withImage)throw new Error("IMAGE_TOKENIZATION_UNAVAILABLE: The selected backend could not count image input.");
 const count=Math.max(0,withImage.count-without.count);
 if(imageCounts.size>=IMAGE_COUNT_CACHE_LIMIT)imageCounts.delete(imageCounts.keys().next().value!);
 imageCounts.set(key,count);return count;
}
export type ProseMeter={count(text:string):number;cutoff(text:string,limit:number):number|null};
// Measures a reply's story text against its length budget as it streams. Exact for models whose token ids are known; otherwise a
// cl100k/o200k or four-characters-per-token estimate, which is close enough to hold a reply near its Output Length.
export function proseMeter(model:Model):ProseMeter{
 const encoding=KNOWN_ENCODINGS.has(model.tokenizerId)?cachedEncoding(model.tokenizerId as "cl100k_base"|"o200k_base"):null,encode=(text:string)=>encoding!.encode(text,[],[]);
 return{
  count:(text)=>encoding?encode(text).length:Math.ceil(text.length/4),
  // The character offset where `text` reaches `limit` tokens, or null while it is shorter. A token is at least one byte, so short text skips encoding.
  cutoff(text,limit){
   let at:number;
   if(!encoding){
    if(text.length<limit*4)return null;
    at=limit*4;
    if(at>0&&at<text.length){const prev=text.charCodeAt(at-1),next=text.charCodeAt(at);if(prev>=0xd800&&prev<=0xdbff&&next>=0xdc00&&next<=0xdfff)at+=1}
   }else{
    if(Buffer.byteLength(text)<limit)return null;
    const tokens=encode(text);
    if(tokens.length<limit)return null;
    let cut=limit,decoded=encoding.decode(tokens.slice(0,cut));
    while(!text.startsWith(decoded)&&cut<tokens.length){cut+=1;decoded=encoding.decode(tokens.slice(0,cut))}
    if(!text.startsWith(decoded)){
     cut=limit;
     while(cut>0&&!text.startsWith(decoded)){cut-=1;decoded=encoding.decode(tokens.slice(0,cut))}
     if(cut===0)return null;
    }
    at=decoded.length;
    if(at>0&&at<text.length){const prev=text.charCodeAt(at-1),next=text.charCodeAt(at);if(prev>=0xd800&&prev<=0xdbff&&next>=0xdc00&&next<=0xdfff)at+=1}
   }
   // Streamed text often ends partway through a word, so the cut moves to the end of the word it lands in and waits until that word is complete.
   const end=at+(/^[\p{L}\p{N}'’-]*/u.exec(text.slice(at))?.[0].length??0);
   return end<text.length?end:null;
  },
 };
}
export function tokenizerForModel(model:Model):ModelTokenizer{
 const local=localTokenizer(model),exactLocal=local&&hasExactTokenIds(model);
 return{
  async encode(text){return exactLocal?local.encode(text):[...text].map((character)=>character.codePointAt(0)??0)},
  async decode(tokens){return exactLocal?local.decode(tokens):String.fromCodePoint(...tokens)},
  async countText(text){
   if(local){const result=await local.countText(text);return{...result,accuracy:exactLocal?"exact":"estimated"}}
   return{count:Math.ceil(text.length/4),accuracy:"estimated",tokenizerId:model.tokenizerId};
  },
  async countRequest(request,signal){
   const hasImages=request.messages.some((message)=>message.images?.length);
   if(exactLocal&&!hasImages)return local.countRequest(request,signal);
   if(model.backendKind==="llamacpp"||model.backendKind==="vllm"){
    try{const count=await nativeRequestCount(request,signal);if(count)return count}
    catch(error){if(signal?.aborted)throw error}
   }
   // Image bytes are not text tokens. Require the backend's real media count.
   if(hasImages)throw new Error("IMAGE_TOKENIZATION_UNAVAILABLE: The selected backend could not count image input.");
   const compiled=compileRequest(request),base=local?await local.countRequest(request,signal):{count:Math.ceil(JSON.stringify(compiled.body).length/4),accuracy:"estimated" as const,tokenizerId:model.tokenizerId};
   return{...base,count:model.backendKind==="openrouter"?Math.ceil(base.count*1.1):base.count,accuracy:model.backendKind==="demo"?base.accuracy:"estimated"};
  },
  countImage(image,signal){return nativeImageCount(model,image,signal)},
 };
}
