import { NextResponse } from "next/server";
import { z } from "zod";
import { getConnectionSecret, saveDiscoveredModels } from "@/db/repositories/ai-settings";
import { nativeEndpoint } from "@/domain/ai";
import { REFUSELESS_MODEL } from "@/domain/refuseless";

const modelListSchema=z.object({data:z.array(z.object({id:z.string(),name:z.string().nullable().optional(),max_model_len:z.number().nullable().optional(),context_length:z.number().nullable().optional(),max_output_tokens:z.number().nullable().optional(),meta:z.object({n_ctx:z.number().nullable().optional()}).passthrough().nullable().optional(),top_provider:z.object({max_completion_tokens:z.number().nullable().optional()}).passthrough().nullable().optional(),supported_parameters:z.array(z.string()).nullable().optional(),default_parameters:z.record(z.unknown()).nullable().optional(),reasoning:z.record(z.unknown()).nullable().optional(),capabilities:z.record(z.unknown()).nullable().optional(),reasoning_efforts:z.array(z.string()).nullable().optional(),reasoning_default:z.string().nullable().optional()}).passthrough()).default([])}).passthrough();
function positiveInt(value:unknown):number|undefined{if(value===null||value===undefined||value==="")return undefined;const num=typeof value==="number"?value:typeof value==="string"?Number(value):NaN;return Number.isFinite(num)&&num>=1?Math.floor(num):undefined}
async function fetchJson(url:string,key:string|null){const response=await fetch(url,{headers:key?{Authorization:`Bearer ${key}`}:{},redirect:"error",signal:AbortSignal.timeout(8000),cache:"no-store"});if(!response.ok)throw new Error(`Connection returned HTTP ${response.status}`);return response.json() as Promise<unknown>}
export async function POST(_request:Request,{params}:{params:Promise<{connectionId:string}>}){
  const connectionId=(await params).connectionId,connection=getConnectionSecret(connectionId);if(!connection)return NextResponse.json({error:"Connection not found"},{status:404});
  try{
    const catalogUrl=connection.kind==="openrouter"?"https://openrouter.ai/api/v1/models":`${connection.baseUrl}/models${connection.kind==="nanogpt"?"?detailed=true":""}`;
    const catalog=modelListSchema.parse(await fetchJson(catalogUrl,connection.kind==="openrouter"?null:connection.apiKey));
    let runtime:Record<string,unknown>={};
    if(connection.kind==="llamacpp")try{const value=await fetchJson(nativeEndpoint(connection.baseUrl,"props"),connection.apiKey);if(value&&typeof value==="object")runtime=value as Record<string,unknown>}catch{}
    if(connection.kind==="vllm")try{const value=await fetchJson(nativeEndpoint(connection.baseUrl,"openapi.json"),connection.apiKey);if(value&&typeof value==="object"&&"paths" in value)runtime={openapi:true}}catch{}
    const serverContext=positiveInt(runtime.n_ctx)??(typeof runtime.default_generation_settings==="object"&&runtime.default_generation_settings&&"n_ctx" in runtime.default_generation_settings?positiveInt(runtime.default_generation_settings.n_ctx):undefined);
    const nonEmpty=catalog.data.filter((item)=>item.id.trim().length>0);
    const selected=connection.kind==="refuseless"?nonEmpty.filter((item)=>item.id===REFUSELESS_MODEL.id):nonEmpty;
    const models=selected.map((item)=>{const modelId=item.id.trim();const contextTokens=positiveInt(item.context_length)??positiveInt(item.max_model_len)??positiveInt(item.meta?.n_ctx)??serverContext??8192;const maxOutputTokens=positiveInt(item.top_provider?.max_completion_tokens)??(connection.kind==="refuseless"?(positiveInt(item.max_output_tokens)??REFUSELESS_MODEL.maxOutputTokens):connection.kind==="nanogpt"?positiveInt(item.max_output_tokens):undefined)??Math.min(4096,contextTokens);return{modelId,label:item.name?.trim()||(connection.kind==="refuseless"?REFUSELESS_MODEL.label:modelId),contextTokens,maxOutputTokens,enabled:true,discovered:{supportedParameters:item.supported_parameters??[],defaultParameters:item.default_parameters,reasoning:item.reasoning,capabilities:item.capabilities,reasoningEfforts:item.reasoning_efforts,reasoningDefault:item.reasoning_default,buildInfo:typeof runtime.build_info==="string"?runtime.build_info:undefined,runtimeContextTokens:serverContext}}});
    const saved=saveDiscoveredModels(connectionId,models);
    return NextResponse.json({connection:saved,identity:{kind:connection.kind,baseUrl:connection.baseUrl,buildInfo:typeof runtime.build_info==="string"?runtime.build_info:null},models:saved.models});
  }catch(error){const message=error instanceof Error?error.message:"Discovery failed";return NextResponse.json({error:message},{status:message==="Connection not found"?404:502})}
}
