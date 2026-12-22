import { z } from "zod";
import { getConnectionSecret, listConnections } from "@/db/repositories/ai-settings";
import type { ConnectionCatalog, ConnectionSecret, ModelRead } from "@/db/repositories/ai-settings";
import type { BackendKind, ModelCapability, ModelRef, ThinkingCapability } from "@/domain/ai";
import { REFUSELESS_MODEL } from "@/domain/refuseless";
import { readSseEvents } from "./sse";

export const generationSettingsSchema = z.object({
  outputLimit: z.number().int().positive().optional(), temperature: z.number().finite().min(0).optional(), topP: z.number().finite().min(0).max(1).optional(), topK: z.number().int().optional(), minP: z.number().finite().min(0).max(1).optional(), presencePenalty: z.number().finite().optional(), frequencyPenalty: z.number().finite().optional(), repetitionPenalty: z.number().finite().positive().optional(), seed: z.number().int().optional(), stop: z.array(z.string()).optional(), minTokens: z.number().int().nonnegative().optional(), logprobs: z.boolean().optional(), topLogprobs: z.number().int().nonnegative().optional(), logitBias: z.record(z.number().finite()).optional(), backendOptions: z.record(z.unknown()).optional(),
}).strict();
export type GenerationSettings = z.infer<typeof generationSettingsSchema>;
// An image's offset is where it sits in the content, right after its lorebook entry's text; images without one follow the text.
export type Message = { role:"system"|"user"|"assistant"; content:string; images?:Array<{name:string;url:string;offset?:number}> };
export type Model = { id:string; connectionId:string|null; backendKind:BackendKind|"demo"; label:string; contextTokens:number; maxOutputTokens:number; tokenizer:"cl100k_base"|"o200k_base"; tokenizerId:string; estimatedTokenCounts:boolean; capabilities:Record<string,ModelCapability>; profile:Record<string,unknown>; thinking?:ThinkingCapability|null; thinkingChoice?:string|null };
export type GenerationRequest = { kind:"generation"|"retry"|"lore"|"title"|"comment"|"summary"|"rewrite"|"chat"; model:Model; messages:Message[]; settings:GenerationSettings };
export type TokenProbability = { text:string; bytes?:number[]; logprob:number; alternatives?:Array<{text:string;bytes?:number[];logprob:number}> };
export type GenerationChunk = {type:"delta";text:string;tokenProbabilities?:TokenProbability[];probabilityError?:"PROBABILITY_DATA_INVALID"}|{type:"finish";finishReason:string;usage?:Record<string,number>;reasoning?:boolean};
export interface GenerationProvider { listModels():Model[]; stream(request:GenerationRequest,signal:AbortSignal):AsyncIterable<GenerationChunk> }

function capability(state:ModelCapability["state"],evidence:ModelCapability["evidence"],min?:number,max?:number,step?:number):ModelCapability { return {state,evidence,...(min===undefined?{}:{min}),...(max===undefined?{}:{max}),...(step===undefined?{}:{step})}; }
const commonCapabilities:Record<string,ModelCapability> = { temperature:capability("supported","runtime",0,2,.05), topP:capability("supported","runtime",0,1,.01), presencePenalty:capability("supported","runtime",-2,2,.05), frequencyPenalty:capability("supported","runtime",-2,2,.05), stop:capability("supported","runtime") };
export const demoModel:Model = { id:"demo", connectionId:null, backendKind:"demo", label:"Demo — deterministic test mode", contextTokens:8192, maxOutputTokens:256, tokenizer:"cl100k_base",tokenizerId:"cl100k_base", estimatedTokenCounts:false, capabilities:{...commonCapabilities,topK:capability("supported","runtime",0,100,1)}, profile:{} };
class DemoProvider implements GenerationProvider {
  listModels(){ return [demoModel]; }
  async *stream(request:GenerationRequest,signal:AbortSignal){
    const prose=request.kind==="chat"?"The demo model can't read your story. Choose another AI model in the story settings to ask about it.":request.kind==="retry"?"A second knock sounded beyond the glass.":"The door opened, and the room fell silent.";
    // With the private notes tool on, the demo model keeps a note too, so notes can be tried and tested offline.
    const output=request.messages.some((message)=>message.role==="system"&&message.content.includes("```ts-note"))?`\`\`\`ts-note\nThe keeper knows who is knocking.\n\`\`\`\n${prose}`:prose;
    for(const word of output.split(/(?<=\s)/)){ if(signal.aborted)return; const {promise,resolve}=Promise.withResolvers<void>(); setTimeout(resolve,20); await promise; if(signal.aborted)return; yield {type:"delta" as const,text:word}; }
    yield {type:"finish" as const,finishReason:"stop"};
  }
}

const LLAMA_OPTIONS = new Set(["typical_p","repeat_last_n","dry_multiplier","dry_base","dry_allowed_length","dry_penalty_last_n","dry_sequence_breakers","xtc_probability","xtc_threshold","dynatemp_range","dynatemp_exponent","mirostat","mirostat_tau","mirostat_eta","min_keep","ignore_eos","samplers","chat_template_kwargs","reasoning_effort","reasoning_format"]);
const VLLM_OPTIONS = new Set(["stop_token_ids","include_stop_str_in_output","ignore_eos","skip_special_tokens","spaces_between_special_tokens","bad_words","chat_template_kwargs","reasoning_effort"]);
function validatedBackendOptions(kind:BackendKind,raw:Record<string,unknown>|undefined){ const allowed=kind==="llamacpp"?LLAMA_OPTIONS:kind==="vllm"?VLLM_OPTIONS:new Set<string>(); const result:Record<string,unknown>={}; for(const [key,value] of Object.entries(raw??{}))if(allowed.has(key))result[key]=value; return result; }
// Anthropic and Gemini models on OpenRouter cache only up to explicit cache_control markers; other providers cache automatically.
const CACHE_MARKER_MODELS=/^(anthropic|google)\//;
export function validThinkingChoice(thinking:ThinkingCapability|null|undefined,choice:string|null|undefined){if(!thinking||!choice)return null;if(thinking.kind==="toggle")return choice==="on"||choice==="off"?choice:null;if(choice==="off")return thinking.canDisable?choice:null;return thinking.options.includes(choice)?choice:null;}
function thinkingFields(kind:BackendKind,model:Model,existingTemplateKwargs?:Record<string,unknown>):Record<string,unknown>{
  const choice=validThinkingChoice(model.thinking,model.thinkingChoice);if(!choice)return{};
  if(kind==="openrouter")return{reasoning:choice==="off"?(model.thinking?.kind==="effort"&&model.thinking.noneEffort?{effort:"none"}:{enabled:false}):{effort:choice}};
  if(kind==="nanogpt")return{reasoning_effort:choice==="off"?"none":choice};
  if(kind==="refuseless")return{reasoning_effort:choice};
  return{chat_template_kwargs:{...(model.profile.backendOptions as {chat_template_kwargs?:Record<string,unknown>}|undefined)?.chat_template_kwargs,...existingTemplateKwargs,enable_thinking:choice==="on"}};
}
function imageContent(content:string,images:NonNullable<Message["images"]>){
  const parts:Array<Record<string,unknown>>=[];let cursor=0;
  for(const image of [...images].sort((left,right)=>(left.offset??content.length)-(right.offset??content.length))){
    const offset=Math.min(content.length,Math.max(cursor,image.offset??content.length));
    if(offset>cursor)parts.push({type:"text",text:content.slice(cursor,offset)});cursor=offset;
    parts.push({type:"text",text:`Reference image for lorebook entry "${image.name}":`},{type:"image_url",image_url:{url:image.url}});
  }
  if(cursor<content.length)parts.push({type:"text",text:content.slice(cursor)});
  return parts;
}
export function compileRequest(request:GenerationRequest):{path:string;body:Record<string,unknown>} {
  const settings=generationSettingsSchema.parse(request.settings),kind=request.model.backendKind;
  if(kind==="demo")return {path:"demo",body:{}};
  const output=Math.min(settings.outputLimit??request.model.maxOutputTokens,request.model.maxOutputTokens);
  const messages=request.messages.map((message,index)=>{
    if(message.images?.length)return{role:message.role,content:imageContent(message.content,message.images)};
    if(kind==="openrouter"&&CACHE_MARKER_MODELS.test(request.model.id)&&index===0&&message.role==="system"&&message.content)return{role:message.role,content:[{type:"text",text:message.content,cache_control:{type:"ephemeral"}}]};
    return message;
  });
  const body:Record<string,unknown>={model:request.model.id,messages,stream:true,...validatedBackendOptions(kind,settings.backendOptions)};
  body[kind==="vllm"?"max_completion_tokens":"max_tokens"]=output;
  const translations:Partial<Record<keyof GenerationSettings,string>>={temperature:"temperature",topP:"top_p",minP:"min_p",presencePenalty:"presence_penalty",frequencyPenalty:"frequency_penalty",seed:"seed",minTokens:"min_tokens",logprobs:"logprobs",topLogprobs:"top_logprobs",logitBias:"logit_bias"};
  for(const [source,target] of Object.entries(translations)){const value=settings[source as keyof GenerationSettings];if(value!==undefined)body[target]=value;}
  if(settings.topK!==undefined){if(kind==="llamacpp")body.top_k=settings.topK<=0?0:settings.topK;else if(kind==="vllm")body.top_k=settings.topK<=0?-1:settings.topK;else if(settings.topK>0)body.top_k=settings.topK;}
  if(settings.repetitionPenalty!==undefined){if(kind==="llamacpp")body.repeat_penalty=settings.repetitionPenalty;else if(kind==="vllm"||kind==="nanogpt"||kind==="openrouter")body.repetition_penalty=settings.repetitionPenalty;}
  if(settings.stop?.length)body.stop=settings.stop;
  if(kind==="openrouter"&&(body.top_k!==undefined||body.min_p!==undefined||body.repetition_penalty!==undefined||body.logprobs===true||body.top_logprobs!==undefined||body.logit_bias!==undefined))body.provider={require_parameters:true};
  const existingTemplateKwargs=body.chat_template_kwargs&&typeof body.chat_template_kwargs==="object"&&!Array.isArray(body.chat_template_kwargs)?body.chat_template_kwargs as Record<string,unknown>:undefined;
  Object.assign(body,thinkingFields(kind,request.model,existingTemplateKwargs));
  return {path:"chat/completions",body};
}
export function openAiBody(request:GenerationRequest){ return compileRequest(request).body; }

// Sampler support: llama.cpp and vLLM take every sampler; OpenRouter lists each model's
// supported_parameters at discovery; NanoGPT forwards samplers only where the upstream
// provider happens to support them and publishes no list, so they stay hidden there.
const SAMPLERS={topK:{param:"top_k",min:0,max:200,step:1,llamacpp:40},minP:{param:"min_p",min:0,max:1,step:.01,llamacpp:.05},repetitionPenalty:{param:"repetition_penalty",min:.8,max:2,step:.01,llamacpp:1}} as const;
const stringList=(value:unknown)=>Array.isArray(value)?value.filter((item):item is string=>typeof item==="string"):[];
export function samplerCapabilities(kind:BackendKind,discovered:Record<string,unknown>){
  const supported=stringList(discovered.supportedParameters),defaults=discovered.defaultParameters&&typeof discovered.defaultParameters==="object"?discovered.defaultParameters as Record<string,unknown>:{};
  return Object.fromEntries(Object.entries(SAMPLERS).map(([name,sampler])=>{
    const local=kind==="llamacpp"||kind==="vllm",state=local||(kind==="openrouter"&&supported.includes(sampler.param))?"supported" as const:"unsupported" as const,fallback=kind==="llamacpp"?sampler.llamacpp:defaults[sampler.param];
    return[name,{...capability(state,local?"runtime":"catalog",sampler.min,sampler.max,sampler.step),...(typeof fallback==="number"?{default:fallback}:{})}];
  })) as Record<string,ModelCapability>;
}
export function thinkingCapability(kind:BackendKind,discovered:Record<string,unknown>,modelId?:string):ThinkingCapability|null{
  if(kind==="llamacpp"||kind==="vllm")return{kind:"toggle"};
  if(kind==="refuseless"){
    const efforts=stringList(discovered.reasoningEfforts),known=modelId===REFUSELESS_MODEL.id;
    const offered=efforts.length?efforts:known?[...REFUSELESS_MODEL.reasoningEfforts]:[];
    if(!offered.length)return null;
    return{kind:"effort",options:offered.filter((effort)=>effort!=="off"),canDisable:offered.includes("off"),noneEffort:false,...(typeof discovered.reasoningDefault==="string"?{defaultEffort:discovered.reasoningDefault}:known?{defaultEffort:REFUSELESS_MODEL.defaultEffort}:{})};
  }
  if(kind==="openrouter"){
    const reasoning=discovered.reasoning&&typeof discovered.reasoning==="object"?discovered.reasoning as Record<string,unknown>:null;
    if(!reasoning)return stringList(discovered.supportedParameters).includes("reasoning")?{kind:"effort",options:["low","medium","high"],canDisable:true,noneEffort:false}:null;
    const efforts=stringList(reasoning.supported_efforts),options=efforts.filter((effort)=>effort!=="none"),noneEffort=efforts.includes("none"),canDisable=noneEffort||reasoning.mandatory===false;
    if(!options.length&&!canDisable)return null;
    return{kind:"effort",options,canDisable,noneEffort,...(typeof reasoning.default_effort==="string"?{defaultEffort:reasoning.default_effort}:{})};
  }
  const capabilities=discovered.capabilities&&typeof discovered.capabilities==="object"?discovered.capabilities as Record<string,unknown>:{},efforts=stringList(discovered.reasoningEfforts),options=efforts.filter((effort)=>effort!=="none");
  if(capabilities.reasoning!==true||(!options.length&&!efforts.includes("none")))return null;
  return{kind:"effort",options,canDisable:efforts.includes("none"),noneEffort:true};
}
function modelFromRows(connection:ConnectionCatalog,row:ModelRead):Model {
  const profile=row.profile;
  const overrides=profile.capabilities&&typeof profile.capabilities==="object"?profile.capabilities as Record<string,ModelCapability>:{};
  const hosted=connection.kind==="openrouter"||connection.kind==="nanogpt"||connection.kind==="refuseless",samplers=samplerCapabilities(connection.kind,row.discovered),thinking=thinkingCapability(connection.kind,row.discovered,row.modelId);
  const sampling=Object.fromEntries(Object.entries(samplers).map(([name,value])=>[name,overrides[name]?{...value,...overrides[name]}:value]));
  return {id:row.modelId,connectionId:connection.id,backendKind:connection.kind,label:row.label,contextTokens:Number(profile.contextTokens)||row.contextTokens,maxOutputTokens:Number(profile.maxOutputTokens)||row.maxOutputTokens,tokenizer:profile.tokenizerId==="o200k_base"?"o200k_base":"cl100k_base",tokenizerId:typeof profile.tokenizerId==="string"?profile.tokenizerId:"cl100k_base",estimatedTokenCounts:hosted||profile.estimatedTokenCounts===true,capabilities:{...commonCapabilities,...overrides,...sampling},profile,thinking,thinkingChoice:validThinkingChoice(thinking,typeof row.preferences.thinking==="string"?row.preferences.thinking:null)};
}
function probabilityBytes(value:unknown):number[]|undefined{
 if(value===undefined||value===null)return undefined;
 if(!Array.isArray(value)||!value.every((byte)=>Number.isInteger(byte)&&Number(byte)>=0&&Number(byte)<=255))throw new Error("invalid bytes");
 return value.map(Number);
}
function probabilityNumber(value:unknown):number{
 if(typeof value!=="number"||!Number.isFinite(value)||value>0)throw new Error("invalid log probability");
 return value;
}
function tokenProbability(value:unknown):TokenProbability{
 if(!value||typeof value!=="object")throw new Error("invalid token probability");
 const record=value as Record<string,unknown>;
 if(typeof record.token!=="string")throw new Error("invalid token text");
 const alternativesRaw=record.top_logprobs;
 if(alternativesRaw!==undefined&&!Array.isArray(alternativesRaw))throw new Error("invalid alternatives");
 const alternatives=(alternativesRaw as unknown[]|undefined)?.map((item)=>{
  if(!item||typeof item!=="object")throw new Error("invalid alternative");
  const alternative=item as Record<string,unknown>;
  if(typeof alternative.token!=="string")throw new Error("invalid alternative text");
  return{text:alternative.token,bytes:probabilityBytes(alternative.bytes),logprob:probabilityNumber(alternative.logprob)};
 });
 return{text:record.token,bytes:probabilityBytes(record.bytes),logprob:probabilityNumber(record.logprob),...(alternatives?.length?{alternatives}:{})};
}
export function parseOpenAiTokenProbabilities(choice:Record<string,unknown>):{records?:TokenProbability[];error?:"PROBABILITY_DATA_INVALID"}{
 if(!("logprobs" in choice)||choice.logprobs===null||choice.logprobs===undefined)return{};
 try{
  if(!choice.logprobs||typeof choice.logprobs!=="object")throw new Error("invalid logprobs");
  const content=(choice.logprobs as Record<string,unknown>).content;
  if(content===null||content===undefined)return{};
  if(!Array.isArray(content))throw new Error("invalid probability content");
  return{records:content.map(tokenProbability)};
 }catch{return{error:"PROBABILITY_DATA_INVALID"}}
}
class HttpProvider implements GenerationProvider {
  constructor(private connection:ConnectionSecret,private models:Model[]){}
  listModels(){return this.models;}
  async *stream(request:GenerationRequest,signal:AbortSignal){
    const compiled=compileRequest(request);
    const response=await fetch(`${this.connection.baseUrl.replace(/\/$/,"")}/${compiled.path}`,{method:"POST",signal,redirect:"error",headers:{"content-type":"application/json",...(this.connection.apiKey?{Authorization:`Bearer ${this.connection.apiKey}`}:{})},body:JSON.stringify(compiled.body)});
    if(!response.ok)throw normalizeProviderError(response.status,await response.text());
    if(!response.body)throw new Error("PROVIDER_STREAM_MISSING: Provider did not return a stream");
    let finished=false,reasoned=false;
    for await(const event of readSseEvents(response.body,signal)){
      if(event.data==="[DONE]"){if(!finished)yield {type:"finish" as const,finishReason:"stop"};return;}
      let parsed:unknown;try{parsed=JSON.parse(event.data);}catch{throw new Error("PROVIDER_STREAM_INVALID: Provider returned malformed stream data");}
      if(parsed&&typeof parsed==="object"&&"error" in parsed&&parsed.error){
        const rawError=parsed.error,status=rawError&&typeof rawError==="object"&&"code" in rawError&&typeof rawError.code==="number"?rawError.code:502;
        throw normalizeProviderError(status,JSON.stringify(parsed));
      }
      if(!parsed||typeof parsed!=="object"||!("choices" in parsed)||!Array.isArray(parsed.choices))continue;
      const choice=parsed.choices[0];if(!choice||typeof choice!=="object")continue;
      const choiceRecord=choice as Record<string,unknown>,delta="delta" in choiceRecord&&choiceRecord.delta&&typeof choiceRecord.delta==="object"&&"content" in choiceRecord.delta?(choiceRecord.delta as Record<string,unknown>).content:undefined,probabilities=parseOpenAiTokenProbabilities(choiceRecord);
      if(!reasoned&&"delta" in choiceRecord&&choiceRecord.delta&&typeof choiceRecord.delta==="object"){const record=choiceRecord.delta as Record<string,unknown>;reasoned=Boolean(record.reasoning||record.reasoning_content);}
      if((typeof delta==="string"&&delta)||probabilities.records?.length||probabilities.error)yield {type:"delta" as const,text:typeof delta==="string"?delta:"",...(probabilities.records?.length?{tokenProbabilities:probabilities.records}:{}),...(probabilities.error?{probabilityError:probabilities.error}:{})};
      const reason="finish_reason" in choiceRecord?choiceRecord.finish_reason:undefined;
      if(typeof reason==="string"){finished=true;yield {type:"finish" as const,finishReason:reason,...(reasoned?{reasoning:true}:{})};}
    }
    if(!finished)yield {type:"finish" as const,finishReason:"stop"};
  }
}
export function normalizeProviderError(status:number,text:string){let message=`Provider returned HTTP ${status}`;try{const value:unknown=JSON.parse(text);if(value&&typeof value==="object"&&"error" in value){const error=value.error;if(typeof error==="string")message=error;else if(error&&typeof error==="object"&&"message" in error&&typeof error.message==="string")message=error.message;}}catch{}return new Error(`PROVIDER_ERROR: ${message.slice(0,500)}`);}
export function resolveModel(ref:ModelRef):{provider:GenerationProvider;model:Model}{if(ref.connectionId===null&&ref.modelId==="demo")return{provider:new DemoProvider(),model:demoModel};if(!ref.connectionId)throw new Error(`MODEL_UNAVAILABLE: Model "${ref.modelId}" has no connection`);const connection=getConnectionSecret(ref.connectionId);if(!connection||!connection.enabled)throw new Error("MODEL_UNAVAILABLE: Connection is missing or disabled");const catalog=listConnections().find((item)=>item.id===connection.id);const row=catalog?.models.find((item)=>item.modelId===ref.modelId&&item.enabled);if(!catalog||!row)throw new Error(`MODEL_UNAVAILABLE: Model "${ref.modelId}" is missing or disabled`);const model=modelFromRows(catalog,row);return{provider:new HttpProvider(connection,[model]),model};}
// Only enabled connections and models are selectable; stories keep their reference to anything disabled.
export function providerCatalogs(){const configured=listConnections().filter((connection)=>connection.enabled).map((connection)=>({id:connection.id,label:connection.name,kind:connection.kind,configured:true,models:connection.models.filter((model)=>model.enabled).map((model)=>modelFromRows(connection,model))})).filter((connection)=>connection.models.length);return[...configured,{id:"demo",label:"Demo",kind:"demo" as const,configured:true,models:[demoModel]}];}
