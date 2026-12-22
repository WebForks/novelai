import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { contextSnapshots, getStory, historyEntries, nodeSteps, resolvedDocument, type HistoryEntry } from "@/db/repositories/stories";
import { entryImage, lorebook } from "@/db/repositories/lorebook";
import { getAppSettings } from "@/db/repositories/ai-settings";
import { contextSettingsSchema, DEFAULT_STICKY_SENDS, DEFAULT_TOOL_ROOM, promptCacheSettingsSchema, toolSettingsSchema } from "@/domain/models";
import { webSearchConfig } from "@/db/repositories/integrations";
import { branchNotes, enabledTools, toolInstructions, type ToolName } from "@/lib/tools/calls";
import { buildContext } from "@/lib/context/build-context";
import { continuationCue } from "@/lib/context/continuation-cue";
import type { BuiltContext } from "@/lib/context/build-context";
import { branchPath, documentText, hasReplyText } from "@/lib/editor/history";
import { seedFromString } from "@/lib/lorebook/activation";
import { continuationPoint, paragraphBefore, textStudioSchema } from "@/lib/editor/schema";
import { defaultSystemPrompt } from "./system-prompt";
import { generationSettingsSchema, resolveModel } from "./provider";
import type { GenerationRequest, Message, Model } from "./provider";
import type { ModelRef } from "@/domain/ai";
import { hasExactTokenIds, tokenizerForModel } from "./tokenizer";

export const generationActionSchema=z.object({requestId:z.string().uuid().optional(),expectedRevision:z.number().int().nonnegative(),baseNodeId:z.string().uuid(),kind:z.enum(["generation","retry"]).default("generation"),commandMode:z.enum(["DO","SAY"]).optional(),command:z.string().max(2_000).optional(),choice:z.object({question:z.string().max(1_000),answer:z.string().min(1).max(1_000)}).optional(),preparedHash:z.string().optional()}).strict();
export type GenerationAction=z.infer<typeof generationActionSchema>;
export type PreparedGeneration={request:GenerationRequest;context:BuiltContext&{responseSettings:ResponseSettings};baseNodeId:string;requestId:string;nodeId:string;modelRef:ModelRef;model:Model;insertionPoint:number;inputRevision:number;inputNodeId:string|null;preparedHash:string;responseSettings:ResponseSettings;tools:ToolName[];replacesNodeId?:string};
export type ResponseSettings={streamResponses:boolean;streamDelayMs:number;continueToSentence:boolean;normalOutputLimit:number;extraReservation:number;toolReservation:number;continuationUnavailableReason?:string};
function parsedMetadata(value:string|null|undefined):unknown{if(!value)return null;try{return JSON.parse(value)}catch{return null}}
// Lore a key activated in the last `sends` generations on this branch. Older snapshots predate keyLoreIds and fall back to every active entry.
function stickyLoreIds(path:Array<{kind?:string;contextSnapshotJson?:string|null}>,sends:number){
 const ids=new Set<string>();if(sends<=0)return ids;
 for(const node of path.filter((item)=>item.kind==="generation"&&item.contextSnapshotJson).slice(-sends)){const snapshot=parsedMetadata(node.contextSnapshotJson) as {keyLoreIds?:unknown;activeLoreIds?:unknown}|null,listed=snapshot?.keyLoreIds??snapshot?.activeLoreIds;if(Array.isArray(listed))for(const id of listed)if(typeof id==="string")ids.add(id)}
 return ids;
}
// The prompt cache state the last generation on this branch was built with, so a retry or another branch picks up the state its own history had.
function previousPromptCache(path:Array<{kind?:string;contextSnapshotJson?:string|null}>){
 const last=path.findLast((item)=>item.kind==="generation"&&item.contextSnapshotJson);
 return(parsedMetadata(last?.contextSnapshotJson) as {promptCache?:{state?:unknown}}|null)?.promptCache?.state??null;
}
// Both lookups above read only the last few generations on the branch, so only those snapshots are loaded.
function recentGenerations(storyId:string,path:HistoryEntry[],sends:number){
 const recent=path.filter((item)=>item.kind==="generation"&&item.hasContextSnapshot).slice(-Math.max(1,sends)),snapshots=contextSnapshots(storyId,recent.map((item)=>item.id));
 return recent.map((item)=>({kind:item.kind,contextSnapshotJson:snapshots.get(item.id)??null}));
}
// A side-chat request builds the same story context with its own system prompt, without the prefill or tool instructions, and keeps
// reserveTokens free after it for the conversation and the answer instead of the story's Output Length.
export type ChatPreparation={systemPrompt?:string;reserveTokens:number;assist?:boolean};
// With tools on, the provider limit gains the tool room and the generate route holds the story text to Output Length itself, so tool blocks never shorten the story.
export async function prepareGeneration(storyId:string,actionInput:GenerationAction,signal?:AbortSignal,chat?:ChatPreparation):Promise<PreparedGeneration>{
 const action=generationActionSchema.parse(actionInput),story=getStory(storyId);if(!story)throw new Error("Story not found");if(story.revision!==action.expectedRevision)throw new Error("REVISION_CONFLICT");const nodes=historyEntries(storyId),requested=nodes.find((node)=>node.id===action.baseNodeId);if(!requested||requested.storyId!==storyId)throw new Error("History base does not belong to story");const baseNodeId=action.kind==="retry"?requested.parentId??requested.id:requested.id,source=resolvedDocument(storyId,baseNodeId),sourceNode=textStudioSchema.nodeFromJSON(source),storyEnd=continuationPoint(sourceNode),modelRef={connectionId:story.connectionId??null,modelId:story.modelId},resolved=resolveModel(modelRef),rawSettings=story.contextSettings&&typeof story.contextSettings==="object"?story.contextSettings:{},legacyPlacements=!Object.hasOwn(rawSettings,"placements")?Object.fromEntries(Object.entries(rawSettings).filter(([key])=>["memory","authorsNote","lore","story"].includes(key))):undefined,contextSettings=contextSettingsSchema.parse({...rawSettings,placements:rawSettings.placements??legacyPlacements}),requestId=action.requestId??randomUUID(),storyForContext=documentText(source,{forContext:true}),book=lorebook(storyId),parsedSettings=generationSettingsSchema.parse(Object.fromEntries(Object.entries(story.generationSettings).filter(([,value])=>value!==null))),preferences=getAppSettings().settings.ai,normalOutputLimit=Math.min(parsedSettings.outputLimit??resolved.model.maxOutputTokens,resolved.model.maxOutputTokens),continuationExact=hasExactTokenIds(resolved.model),continueToSentence=preferences.continueToSentence&&continuationExact,extraReservation=continueToSentence?Math.min(40,Math.max(0,resolved.model.maxOutputTokens-normalOutputLimit)):0,toolSettings=contextSettings.tools??toolSettingsSchema.parse({}),tools=chat?new Set<ToolName>():enabledTools(toolSettings,Boolean(webSearchConfig())),toolReservation=tools.size?Math.min(toolSettings.room??DEFAULT_TOOL_ROOM,Math.max(0,resolved.model.maxOutputTokens-normalOutputLimit-extraReservation)):0,effectiveOutputLimit=chat?chat.reserveTokens:normalOutputLimit+extraReservation+toolReservation,responseSettings:ResponseSettings={streamResponses:preferences.streamResponses,streamDelayMs:preferences.streamDelayMs,continueToSentence,normalOutputLimit,extraReservation,toolReservation,...(preferences.continueToSentence&&!continuationExact?{continuationUnavailableReason:"An exact tokenizer is required for sentence continuation."}:{})};
 // Lorebook images travel with their entries: the context builder asks for an image's media tokens once its entry is placed and charges them beside the entry's text.
 const imageSkipReason=resolved.model.capabilities.vision?.state!=="supported"?"Selected model does not support image input":null,tokenizer=tokenizerForModel(resolved.model);
 const imageEntries=new Map(book.entries.filter((entry)=>entry.imageUpdatedAt!=null).map((entry)=>[entry.id,entry]));
 const path=branchPath(nodes,baseNodeId),cacheSettings=promptCacheSettingsSchema.parse(contextSettings.promptCache??{}),stickySends=contextSettings.loreActivation?.stickySends??DEFAULT_STICKY_SENDS,recent=recentGenerations(storyId,path,stickySends);
 // A reply sent after the reader deleted the branch's last reply is another version of that reply, so the versions menu lists them together.
 // The last reply must have written text marked as its own, or there is nothing it could have been deleted from.
 const lastReply=path.findLast((node)=>node.kind==="generation"),replacesNodeId=lastReply&&nodeSteps(storyId,lastReply.id)?.includes(`"kind":"ai","sourceNodeId":"${lastReply.id}"`)&&!hasReplyText(sourceNode,lastReply.id)?lastReply.id:undefined;
 // The notes a deleted reply wrote go with it, as a retried reply's do.
 const notes=tools.has("note")?branchNotes(nodes.map((node)=>({id:node.id,parentId:node.parentId,metadata:parsedMetadata(node.generationMetadataJson)})),baseNodeId,20,replacesNodeId).map((note)=>`- ${note}`).join("\n"):"";
 const promptCache=cacheSettings.enabled?{settings:cacheSettings,previous:previousPromptCache(recent),send:path.filter((node)=>node.kind==="generation").length}:undefined;
 // A reply that goes on inside an unfinished sentence or line of dialogue is told so right after the story. A side chat or assist call is not continuing the story.
 const cue=chat?"":continuationCue(paragraphBefore(sourceNode,storyEnd));
 const trailingParts=[
  ...(action.command?[`${action.commandMode??"DO"}: ${action.command}`]:[]),
  ...(action.choice?[`[The reader answered your question${action.choice.question?` "${action.choice.question}"`:""}: ${action.choice.answer}]`]:[]),
 ];
 const trailingText=trailingParts.join("\n\n");
 const trailingTokens=trailingText?(await tokenizer.countText(`\n\n${trailingText}`,signal)).count+8:0;
 const contextLimit=Math.min(resolved.model.contextTokens,contextSettings.maxContextTokens??resolved.model.contextTokens),fits=(tokens:number)=>tokens+effectiveOutputLimit<=contextLimit;
 const systemPrompt=chat?.systemPrompt!==undefined?chat.systemPrompt:[story.system_prompt||defaultSystemPrompt(resolved.model),toolInstructions(tools,normalOutputLimit)].filter(Boolean).join("\n\n");

 const buildForLimit=async(buildLimit:number,allowImages:boolean)=>{
  const loreImages=new Map<string,{name:string;url:string;updatedAt:number;hidden:boolean;reason:string|null}>();
  const loreImageTokens=async(entryId:string)=>{
   const entry=imageEntries.get(entryId),image=entry?entryImage(storyId,entryId):undefined;if(!entry||!image)return null;
   const status={name:entry.name,url:`data:${image.mime};base64,${image.data.toString("base64")}`,updatedAt:image.updated_at,hidden:entry.hidden,reason:allowImages?imageSkipReason:"The request did not fit the context with images"};loreImages.set(entryId,status);
   if(status.reason)return null;
   try{return await tokenizer.countImage({name:status.name,url:status.url},signal)}
   catch(error){if(signal?.aborted)throw error;status.reason="Backend could not count image input";return null}
  };
  const context=await buildContext({promptCache,loreImageTokens,notes,cue,model:resolved.model,outputLimit:effectiveOutputLimit+trailingTokens,systemPrompt,prefill:chat?"":story.prefill||"",storyText:storyForContext,memory:story.memory,authorsNote:story.authors_note,genre:story.genre,tags:story.tags,mode:story.mode,modelId:resolved.model.id,lorebook:book,placements:contextSettings.placements,maxContextTokens:buildLimit,ephemeralEntries:contextSettings.ephemeralEntries,loreSearchRange:contextSettings.loreActivation?.searchRange,stickyLoreIds:stickyLoreIds(recent,stickySends),currentStep:path.filter((node)=>["user-input","generation"].includes(node.kind??"")).length,activationSeed:seedFromString(requestId)});
  const placements=new Map((context.loreImagePlacements??[]).map((placement)=>[placement.entryId,placement])),images:NonNullable<Message["images"]>=[];
  context.loreImages=[...loreImages].map(([entryId,status])=>{
   const placement=placements.get(entryId),offset=status.reason?null:placement?.offset??null,sent=offset!==null;
   if(sent)images.push({name:status.name,url:status.url,offset});
   return{entryId,name:status.hidden?"[Hidden Lorebook Entry]":status.name,updatedAt:status.updatedAt,hidden:status.hidden,sent,reason:status.reason??(sent?"Placed with its lorebook entry":"Not enough context left for the image"),...(placement?{tokens:placement.tokens}:{})};
  });
  const commonKeys=chat?.assist?(["temperature","topP","presencePenalty","frequencyPenalty"] as const):(["temperature","topP","presencePenalty","frequencyPenalty","stop"] as const);
  const {logprobs:explicitLogprobs,topLogprobs:explicitTopLogprobs,logitBias:explicitLogitBias}=parsedSettings;
  const common=Object.fromEntries(commonKeys.flatMap((name)=>parsedSettings[name]!==undefined&&resolved.model.capabilities[name]?.state!=="unsupported"?[[name,parsedSettings[name]]]:[]));
  const samplers=Object.fromEntries((["topK","minP","repetitionPenalty"] as const).flatMap((name)=>parsedSettings[name]!==undefined&&resolved.model.capabilities[name]?.state==="supported"?[[name,parsedSettings[name]]]:[]));
  const extraKeys=chat?.assist?(["seed","backendOptions"] as const):(["seed","minTokens","backendOptions"] as const);
  const extras=Object.fromEntries(extraKeys.flatMap((name)=>parsedSettings[name]!==undefined?[[name,parsedSettings[name]]]:[]));
  const logitBias:Record<string,number>=chat?.assist?{}:{...explicitLogitBias};
  if(!chat?.assist&&hasExactTokenIds(resolved.model)){
   const activeLoreSet=new Set(context.activeLoreIds),disabledCategories=new Set(book.categories.filter((category)=>!category.enabled).map((category)=>category.id));
   const biasGroups=[
    ...(contextSettings.phraseBiasGroups??[]).filter((group)=>group.enabled&&group.bias!==0),
    ...book.entries.filter((entry)=>entry.enabled&&!(entry.categoryId&&disabledCategories.has(entry.categoryId))).flatMap((entry)=>{const active=activeLoreSet.has(entry.id);return entry.phraseBiasGroups.filter((group)=>group.enabled&&group.bias!==0&&(active||group.whenInactive))}),
    ...book.categories.filter((category)=>category.enabled).flatMap((category)=>{const active=book.entries.some((entry)=>entry.categoryId===category.id&&activeLoreSet.has(entry.id));return category.categoryBiasGroups.filter((group)=>group.enabled&&group.bias!==0&&(active||group.whenInactive))}),
   ];
   for(const group of biasGroups){
    for(const phrase of group.phrases){
     if(!phrase)continue;
     for(const tokenId of await tokenizer.encode(phrase,signal)){
      const key=String(tokenId);
      logitBias[key]=Math.max(-100,Math.min(100,(logitBias[key]??0)+group.bias));
     }
    }
   }
  }
  const probabilityRequested=!chat?.assist&&resolved.model.capabilities.logprobs?.state!=="unsupported"&&(explicitLogprobs??(preferences.tokenProbabilities||preferences.editorTokenProbabilities));
  const probabilitySettings=chat?.assist?{}:probabilityRequested?{logprobs:true,topLogprobs:explicitTopLogprobs??5}:explicitLogprobs===false?{logprobs:false}:{};
  const settings={...common,...samplers,...extras,...(Object.keys(logitBias).length?{logitBias}:{}),outputLimit:effectiveOutputLimit,...probabilitySettings};
  // Merge action.command / action.choice into the narrative user turn (before any trailing assistant prefill) so strict templates never see consecutive user turns or misordered prefill.
  const textMessages:Message[]=trailingText?context.messages.map((message,index)=>index===1&&message.role==="user"?{...message,content:message.content?`${message.content}\n\n${trailingText}`:trailingText}:message):context.messages;
  const counted=async(withImages:boolean)=>{
   const messages=withImages?textMessages.map((message,index)=>index===1?{...message,images}:message):textMessages;
   const request:GenerationRequest={kind:action.kind,model:resolved.model,messages,settings};
   return{request,count:await tokenizer.countRequest(request,signal)};
  };
  let attempt:Awaited<ReturnType<typeof counted>>,imageDropReason:string|null=null;
  try{attempt=await counted(images.length>0)}
  catch(error){
   // A backend that cannot count (or decode) the images still gets the text; the viewer says why they stayed behind.
   if(signal?.aborted||!images.length)throw error;
   imageDropReason="Backend could not count image input";attempt=await counted(false);
  }
  // Images are budgeted beside their entries, but story text tokens are estimated; if the exact count still overflows, the text goes without them.
  if(images.length&&!imageDropReason&&!fits(attempt.count.count)){imageDropReason="The request did not fit the context with images";attempt=await counted(false)}
  const dropReason=imageDropReason;if(dropReason)context.loreImages=context.loreImages.map((image)=>image.sent?{...image,sent:false,reason:dropReason}:image);
  return{context,request:attempt.request,count:attempt.count};
 };

 let buildLimit=contextLimit,built=await buildForLimit(buildLimit,true),previousCount=built.count.count;
 // Re-trim if exact/estimated request counting (e.g. OpenRouter 1.1x or native model tokenizer) exceeded contextLimit.
 for(let pass=0;pass<3&&!fits(built.count.count);pass++){
  const excess=built.count.count+effectiveOutputLimit-contextLimit;
  const step=Math.max(64,Math.ceil(excess*(resolved.model.backendKind==="openrouter"?1.15:1.05))+32);
  const nextLimit=Math.max(effectiveOutputLimit,buildLimit-step);
  if(nextLimit>=buildLimit)break;
  buildLimit=nextLimit;
  const candidate=await buildForLimit(buildLimit,false);
  built=candidate;
  if(candidate.count.count>=previousCount)break;
  previousCount=candidate.count.count;
 }
 const {context,request,count}=built;
 if(!fits(count.count))throw new Error("CONTEXT_LIMIT_EXCEEDED");
 const enrichedContext={...context,requestTokens:count.count,tokenAccuracy:count.accuracy,tokenizerId:count.tokenizerId,responseSettings,modelRef,viewer:context.viewer?{...context.viewer,stages:context.viewer.stages.map((stage)=>stage.name==="Request"?{...stage,usedTokens:count.count,remainingTokens:Math.max(0,contextLimit-effectiveOutputLimit-count.count)}:stage)}:undefined};
 const hashPayload={model:{connectionId:resolved.model.connectionId,id:resolved.model.id,profile:resolved.model.profile},revision:story.revision,action:{...action,preparedHash:undefined},request,responseSettings};
 const preparedHash=createHash("sha256").update(JSON.stringify(hashPayload)).digest("hex");
 return{request,context:enrichedContext,baseNodeId,requestId,nodeId:randomUUID(),modelRef,model:resolved.model,insertionPoint:storyEnd,inputRevision:story.revision,inputNodeId:story.currentNodeId,preparedHash,responseSettings,tools:[...tools],...(replacesNodeId?{replacesNodeId}:{})};
}
