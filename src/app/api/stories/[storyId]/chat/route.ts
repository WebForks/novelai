import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStory } from "@/db/repositories/stories";
import { chatTurn, chatTurns, clearChat, saveChatTurn, type ChatTurn } from "@/db/repositories/chat";
import { prepareGeneration } from "@/lib/ai/prepare-generation";
import { resolveModel, type GenerationProvider, type GenerationRequest } from "@/lib/ai/provider";
import { tokenizerForModel } from "@/lib/ai/tokenizer";
import { activeGeneration, beginGeneration, emitGeneration, encodeGenerationEvent, finishGeneration, recentGeneration, runningGeneration, stopGeneration, subscribeGeneration, type GenerationSession } from "@/lib/ai/generation-session";
import { CHAT_QUESTION_CHARS, CHAT_SYSTEM_PROMPT, chatAnswerTokens, chatHistoryTokens, chatMessages } from "@/lib/chat/prompt";

// The side chat beside a story. An answer runs in the same session store as a story reply, under a key of its own: like a reply it
// goes on and is saved when the phone drops the connection, the client can attach to it again by request id, and Stop keeps what
// it wrote. Its own key means asking never waits for, or holds up, a reply to the story.
const chatKey=(storyId:string)=>`chat:${storyId}`;
const STREAM_HEADERS={"content-type":"text/event-stream","cache-control":"no-cache",connection:"keep-alive"};
const eventResponse=(data:unknown,status=200)=>new Response(encodeGenerationEvent(data),{status,headers:{"content-type":"text/event-stream","cache-control":"no-cache"}});
const askSchema=z.object({requestId:z.string().uuid(),question:z.string().trim().min(1).max(CHAT_QUESTION_CHARS)}).strict();
const stopSchema=z.union([z.object({requestId:z.string().uuid()}).strict(),z.object({clear:z.literal(true)}).strict()]);
type PreparedChat={provider:GenerationProvider;request:GenerationRequest};

// Backend errors arrive as "CODE: message"; the reader sees the message.
function readable(error:unknown){
 const message=error instanceof Error?error.message:"The answer failed";
 if(message==="CONTEXT_LIMIT_EXCEEDED")return "The story's Memory, lore, and this question don't leave room for an answer in the model's context. Shorten the question, or the Memory and always-on lore.";
 return message.replace(/^[A-Z_]+: /,"");
}

// A request id the server already knows: its saved answer, the answer still being written (with what was missed), or how an
// answer that saved nothing ended. Null for one it has never seen.
function knownRequest(storyId:string,requestId:string){
 const elsewhere=()=>eventResponse({type:"error",code:"REQUEST_ID_CONFLICT",message:"Request ID belongs to another story"},409);
 const saved=chatTurn(requestId);
 if(saved)return saved.storyId===storyId?eventResponse({type:"done",requestId,turn:saved.turn}):elsewhere();
 const running=runningGeneration(requestId);
 if(running)return running.storyId===chatKey(storyId)?new Response(subscribeGeneration(running,{attached:true}),{headers:STREAM_HEADERS}):elsewhere();
 const ended=recentGeneration(requestId);
 if(ended)return ended.storyId===chatKey(storyId)?eventResponse(ended.terminal):elsewhere();
 return null;
}

// The story as its model sees it, with room kept after it for the newest earlier turns that fit, the question, and the answer.
async function prepareChat(storyId:string,question:string,signal:AbortSignal):Promise<PreparedChat>{
 const story=getStory(storyId);if(!story)throw new Error("Story not found");
 const {provider,model}=resolveModel({connectionId:story.connectionId??null,modelId:story.modelId}),tokenizer=tokenizerForModel(model);
 const configured=Number((story.contextSettings as {maxContextTokens?:unknown}|undefined)?.maxContextTokens),limit=Math.min(model.contextTokens,configured>0?configured:model.contextTokens);
 const answerTokens=chatAnswerTokens(limit,model.maxOutputTokens),turns=chatTurns(storyId);
 // Estimates, with a little over for each message's framing; the whole request is counted below.
 const sizes=await Promise.all(turns.map(async(turn)=>(await tokenizer.countText(`${turn.question}\n${turn.answer}`,signal)).count+16));
 let used=(await tokenizer.countText(question,signal)).count+64,first=turns.length;
 const historyLimit=chatHistoryTokens(limit);
 while(first>0&&used+sizes[first-1]<=historyLimit)used+=sizes[--first];
 let kept=turns.slice(first);
 // The chat reads the story as last saved. A save landing while this reads it is picked up by reading once more.
 const prepare=()=>{const current=getStory(storyId);if(!current)throw new Error("Story not found");return prepareGeneration(storyId,{expectedRevision:current.revision,baseNodeId:current.currentNodeId,kind:"generation"},signal,{systemPrompt:CHAT_SYSTEM_PROMPT,reserveTokens:answerTokens+used})};
 const prepared=await prepare().catch((error)=>{if(error instanceof Error&&error.message==="REVISION_CONFLICT")return prepare();throw error});
 for(;;){
  const request:GenerationRequest={kind:"chat",model,messages:chatMessages(prepared.request.messages,kept,question),settings:{temperature:.7,outputLimit:answerTokens}};
  try{if((await tokenizer.countRequest(request,signal)).count+answerTokens<=limit)return{provider,request}}
  catch(error){if(signal.aborted||!prepared.request.messages.some((message)=>message.images?.length))throw error;const textOnly=prepared.request.messages.map((message)=>message.images?{role:message.role,content:message.content}:message);const fallback:GenerationRequest={kind:"chat",model,messages:chatMessages(textOnly,kept,question),settings:{temperature:.7,outputLimit:answerTokens}};if((await tokenizer.countRequest(fallback,signal)).count+answerTokens<=limit)return{provider,request:fallback}}
  if(!kept.length){
   if(prepared.request.messages.some((message)=>message.images?.length)){
    const textOnly=prepared.request.messages.map((message)=>message.images?{role:message.role,content:message.content}:message);
    const fallback:GenerationRequest={kind:"chat",model,messages:chatMessages(textOnly,kept,question),settings:{temperature:.7,outputLimit:answerTokens}};
    if((await tokenizer.countRequest(fallback,signal)).count+answerTokens<=limit)return{provider,request:fallback};
   }
   throw new Error("CONTEXT_LIMIT_EXCEEDED");
  }
  kept=kept.slice(1);
 }
}

const globalChatEpochs=globalThis as typeof globalThis&{textStudioChatEpochs?:Map<string,number>};
const chatEpochs=globalChatEpochs.textStudioChatEpochs??new Map<string,number>();globalChatEpochs.textStudioChatEpochs=chatEpochs;
const chatEpoch=(storyId:string)=>chatEpochs.get(storyId)??0;
const bumpChatEpoch=(storyId:string)=>{chatEpochs.set(storyId,chatEpoch(storyId)+1)};

// Writes the answer and saves it with its question. Stopped, it keeps what it wrote; a failure saves nothing, and the client
// offers the question again.
async function runChat(session:GenerationSession,storyId:string,question:string,{provider,request}:PreparedChat,epoch:number){
 const emit=(event:{type:string;[key:string]:unknown})=>emitGeneration(session,event);
 let finishReason="stop",failure:unknown=null,settlement:Parameters<typeof finishGeneration>[1]|undefined;
 try{
  emit({type:"meta",requestId:session.requestId,question});
  try{for await(const chunk of provider.stream(request,session.controller.signal)){if(chunk.type==="delta"){if(chunk.text)emit({type:"delta",text:chunk.text})}else finishReason=chunk.finishReason}}
  catch(error){failure=error}
  if(session.finished)return;
  if(chatEpoch(storyId)!==epoch){const message="Chat was cleared";emit({type:"error",code:"STOPPED_EMPTY",message});settlement={status:"stopped",message};return}
  const answer=session.text.trim();
  if(answer&&(failure===null||session.stopped)){
   let turn:ChatTurn;
   try{turn=saveChatTurn(storyId,{id:session.requestId,question,answer,finishReason:session.stopped?"stopped":finishReason==="length"?"length":"stop"})}
   catch{const message="The answer couldn't be saved";emit({type:"error",code:"CHAT_FAILED",message});settlement={status:"failed",message};return}
   emit({type:"done",requestId:session.requestId,turn});settlement={status:session.stopped?"stopped":"completed",value:turn};
   return;
  }
  if(session.stopped){emit({type:"error",code:"STOPPED_EMPTY",message:"Stopped before the answer began"});settlement={status:"stopped"};return}
  const message=failure?readable(failure):finishReason==="length"?"The model used its whole output budget before answering. Set Thinking to Off or Low in the story's AI settings.":"The model returned no answer.";
  emit({type:"error",code:"CHAT_FAILED",message});settlement={status:"failed",message};
 }catch(error){
  const message=readable(error);emit({type:"error",code:"CHAT_FAILED",message});settlement={status:"failed",message};
 }finally{
  finishGeneration(session,settlement??{status:"failed",message:"The answer ended unexpectedly"});
 }
}

// The chat so far, and the question still being answered (from another device, or before this one reloaded), if any.
// With ?requestId=, attaches to that answer instead.
export async function GET(request:NextRequest,{params}:{params:Promise<{storyId:string}>}){
 const storyId=(await params).storyId,requestId=request.nextUrl.searchParams.get("requestId");
 if(requestId!==null){
  if(!z.string().uuid().safeParse(requestId).success)return eventResponse({type:"error",code:"INVALID_REQUEST",message:"Invalid chat request"},400);
  return knownRequest(storyId,requestId)??eventResponse({type:"error",code:"GENERATION_NOT_FOUND",message:"This answer is no longer being written"},404);
 }
 if(!getStory(storyId))return NextResponse.json({error:"Story not found"},{status:404});
 const active=activeGeneration(chatKey(storyId)),meta=active?runningGeneration(active.requestId)?.meta:null;
 return NextResponse.json({turns:chatTurns(storyId),active:active?{requestId:active.requestId,question:typeof meta?.question==="string"?meta.question:""}:null});
}

export async function POST(request:NextRequest,{params}:{params:Promise<{storyId:string}>}){
 let body:z.infer<typeof askSchema>;
 try{body=askSchema.parse(await request.json())}
 catch(cause){
  const tooLong=cause instanceof z.ZodError&&cause.issues.some((issue)=>issue.path[0]==="question"&&issue.code==="too_big");
  return eventResponse({type:"error",code:"INVALID_REQUEST",message:tooLong?`Questions can be up to ${CHAT_QUESTION_CHARS.toLocaleString("en-US")} characters.`:"Write a question first."},400);
 }
 const storyId=(await params).storyId;
 // Asking again with the same request id (a client that lost the connection) never asks twice.
 const known=knownRequest(storyId,body.requestId);if(known)return known;
 if(!getStory(storyId))return eventResponse({type:"error",code:"NOT_FOUND",message:"Story not found"},404);
 const busy=(requestId:string)=>eventResponse({type:"error",code:"GENERATION_IN_PROGRESS",message:"Another question about this story is still being answered",requestId},409);
 const active=activeGeneration(chatKey(storyId));if(active)return busy(active.requestId);
 const epoch=chatEpoch(storyId);
 let prepared:PreparedChat;
 try{prepared=await prepareChat(storyId,body.question,request.signal)}
 catch(error){const message=readable(error);return eventResponse({type:"error",code:"CHAT_FAILED",message},message==="Story not found"?404:400)}
 const againKnown=knownRequest(storyId,body.requestId);if(againKnown)return againKnown;
 if(!getStory(storyId))return eventResponse({type:"error",code:"NOT_FOUND",message:"Story not found"},404);
 if(chatEpoch(storyId)!==epoch)return eventResponse({type:"error",code:"CHAT_CLEARED",message:"The chat was cleared. Ask again if you still want an answer."},409);
 let session:GenerationSession;
 try{session=beginGeneration(chatKey(storyId),body.requestId)}
 catch{const again=knownRequest(storyId,body.requestId);if(again)return again;const running=activeGeneration(chatKey(storyId));return running?busy(running.requestId):eventResponse({type:"error",code:"REQUEST_ID_CONFLICT",message:"Request ID is already in use"},409)}
 // The response only watches the answer, which runs on (and is saved) if this client goes away.
 const stream=subscribeGeneration(session,{attached:false});
 void runChat(session,storyId,body.question,prepared,epoch);
 return new Response(stream,{headers:STREAM_HEADERS});
}

// {requestId} stops that answer, keeping what it wrote; {clear:true} stops any answer and empties the chat.
export async function DELETE(request:NextRequest,{params}:{params:Promise<{storyId:string}>}){
 let body:z.infer<typeof stopSchema>;
 try{body=stopSchema.parse(await request.json())}catch{return NextResponse.json({error:"Invalid chat request"},{status:400})}
 const storyId=(await params).storyId,key=chatKey(storyId);
 if("requestId" in body){
  const settled=await stopGeneration(key,body.requestId);if(settled)return NextResponse.json(settled);
  const saved=chatTurn(body.requestId);if(saved?.storyId===storyId)return NextResponse.json({status:"completed",value:saved.turn});
  const ended=recentGeneration(body.requestId);if(ended?.storyId===key)return NextResponse.json(ended.settlement);
  return NextResponse.json({error:"This answer is no longer being written"},{status:404});
 }
 bumpChatEpoch(storyId);
 const active=activeGeneration(key);if(active)await stopGeneration(key,active.requestId);
 clearChat(storyId);
 return NextResponse.json({turns:[]});
}
