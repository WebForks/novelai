import { NextRequest, NextResponse } from "next/server";
import { Fragment, Slice } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { z } from "zod";
import { findRequestNode, getStory, resolvedDocument, saveNode, storySnapshot } from "@/db/repositories/stories";
import { generationActionSchema, prepareGeneration } from "@/lib/ai/prepare-generation";
import { resolveModel, type TokenProbability } from "@/lib/ai/provider";
import { activeGeneration, beginGeneration, emitGeneration, encodeGenerationEvent, finishGeneration, recentGeneration, runningGeneration, stopGeneration, subscribeGeneration, type GenerationEvent, type GenerationSession } from "@/lib/ai/generation-session";
import { documentText } from "@/lib/editor/history";
import { paragraphBefore, textStudioSchema } from "@/lib/editor/schema";
import { canonicalProbabilityText } from "@/lib/editor/token-probabilities";
import { proseMeter } from "@/lib/ai/tokenizer";
import { paragraphJoiner, probabilityPrefix, reopenedQuoteTrimmer, restatementTrimmer, sentenceBoundaryAfter, tokenParagraphJoiner, type ReleasedProse } from "@/lib/ai/response";
import { scheduleSummaries } from "@/lib/summary/job";
import { MAX_TOOL_ROUNDS, parseQuestion, SYSTEM_TOOLS, ToolStreamParser, wordsFor, type ToolEvent } from "@/lib/tools/calls";
import { systemInfo, webSearch } from "@/lib/tools/run";
import { webSearchConfig } from "@/db/repositories/integrations";
import type { Message } from "@/lib/ai/provider";

// The reply is saved as the steps that add it, so a generation node stores the new text rather than another copy of the story.
function appendGeneration(document:Record<string,unknown>,text:string,nodeId:string,position:number){const source=textStudioSchema.nodeFromJSON(document),transform=new Transform(source);if(text){const mark=textStudioSchema.marks.origin.create({kind:"ai",sourceNodeId:nodeId}),lines=text.split(/\r\n?|\n/);if(source.resolve(position).parent.inlineContent){let cursor=position;for(let index=0;index<lines.length;index+=1){if(index>0){transform.split(cursor);cursor+=2}if(lines[index]){transform.insert(cursor,textStudioSchema.text(lines[index],[mark]));cursor+=lines[index].length}}}else{const blocks=lines.map((line)=>textStudioSchema.nodes.paragraph.create(null,line?textStudioSchema.text(line,[mark]):undefined));transform.replaceRange(position,position,new Slice(Fragment.fromArray(blocks),0,0));}}return{document:transform.doc.toJSON() as Record<string,unknown>,steps:transform.steps.map((step)=>step.toJSON())};}
// Every text edit, undo, or redo moves the story to another history node, so an unchanged node means unchanged text.
// Settings saved while the reply streamed (sliders, memory, lorebook) only bump the revision and must not discard the reply.
function expectedRevision(storyId:string,prepared:{inputRevision:number;inputNodeId:string|null}){const latest=getStory(storyId);return latest&&latest.currentNodeId===prepared.inputNodeId?latest.revision:prepared.inputRevision}
// After a tool call the reply so far becomes an assistant turn and the result a user turn; a prefill stays the start of the first assistant turn.
function continuationMessages(messages:Message[],turns:Array<{assistant:string;result:string}>):Message[]{const last=messages.at(-1),prefill=last?.role==="assistant"?last.content:"",base=prefill?messages.slice(0,-1):messages;return[...base,...turns.flatMap((turn,index)=>[{role:"assistant" as const,content:(index===0?prefill:"")+turn.assistant},{role:"user" as const,content:turn.result}])]}
const STREAM_HEADERS={"content-type":"text/event-stream","cache-control":"no-cache",connection:"keep-alive"};
function eventResponse(data:unknown,status=200){return new Response(encodeGenerationEvent(data),{status,headers:{"content-type":"text/event-stream","cache-control":"no-cache"}});}
// A request id the server already knows: its saved reply is sent again, a reply still being written is attached to (with what the
// client missed), and a reply that ended without saving reports how it ended. Null for a request id it has never seen.
function knownRequest(storyId:string,requestId:string){
 const elsewhere=()=>eventResponse({type:"error",code:"REQUEST_ID_CONFLICT",message:"Request ID belongs to another story"},409);
 const completed=findRequestNode(requestId);
 if(completed){if(completed.storyId!==storyId)return elsewhere();const metadata=completed.generationMetadataJson?JSON.parse(completed.generationMetadataJson):null;return eventResponse({type:"done",requestId,nodeId:completed.id,snapshot:storySnapshot(storyId),finishReason:metadata?.finishReason||"stop",...(metadata?{metadata}:{})});}
 const running=runningGeneration(requestId);
 if(running){if(running.storyId!==storyId)return elsewhere();return new Response(subscribeGeneration(running,{attached:true}),{headers:STREAM_HEADERS});}
 const ended=recentGeneration(requestId);
 if(ended){if(ended.storyId!==storyId)return elsewhere();return eventResponse(ended.terminal);}
 return null;
}
export async function POST(request:NextRequest,{params}:{params:Promise<{storyId:string}>}){
 let raw:unknown;try{raw=await request.json()}catch{return eventResponse({type:"error",code:"INVALID_REQUEST",message:"Invalid generation request"},400)}const parsed=generationActionSchema.safeParse(raw);if(!parsed.success)return eventResponse({type:"error",code:"INVALID_REQUEST",message:"Invalid generation request"},400);const storyId=(await params).storyId,requestId=parsed.data.requestId;
 // Sending the same request again (a client that lost the connection, or retried a request that got no answer) never starts a second reply.
 if(requestId){const known=knownRequest(storyId,requestId);if(known)return known;}
 if(!getStory(storyId))return eventResponse({type:"error",code:"NOT_FOUND",message:"Story not found"},404);
 // One reply per story. A reply already being written, maybe from another device, is named so this client can watch it instead.
 const active=activeGeneration(storyId);if(active)return eventResponse({type:"error",code:"GENERATION_IN_PROGRESS",message:"A reply is already being written for this story",requestId:active.requestId},409);
 let prepared;try{prepared=await prepareGeneration(storyId,parsed.data,request.signal);if(parsed.data.preparedHash&&parsed.data.preparedHash!==prepared.preparedHash)throw new Error("PREVIEW_STALE");}catch(error){const message=error instanceof Error?error.message:"Preparation failed";return eventResponse({type:"error",code:message,message},message==="Story not found"?404:message==="REVISION_CONFLICT"||message==="PREVIEW_STALE"?409:400)}
 // Re-check after async preparation so a duplicate requestId or concurrent edit/delete doesn't start a redundant or stale generation.
 {const known=knownRequest(storyId,prepared.requestId);if(known)return known;}
 const currentAfterPrep=getStory(storyId);
 if(!currentAfterPrep)return eventResponse({type:"error",code:"NOT_FOUND",message:"Story not found"},404);
 if(currentAfterPrep.currentNodeId!==prepared.inputNodeId)return eventResponse({type:"error",code:"REVISION_CONFLICT",message:"REVISION_CONFLICT"},409);
 let session;try{session=beginGeneration(storyId,prepared.requestId);}catch(error){const message=error instanceof Error?error.message:"GENERATION_IN_PROGRESS";const known=message==="GENERATION_IN_PROGRESS"?knownRequest(storyId,prepared.requestId):null;if(known)return known;const running=activeGeneration(storyId);return eventResponse({type:"error",code:message,message,...(running?{requestId:running.requestId}:{})},409)}
 // The response only watches the reply. The reply runs on, and is saved, even if this client goes away; it can attach again with GET.
 const stream=subscribeGeneration(session,{attached:false});
 void runGeneration(session,storyId,prepared);
 return new Response(stream,{headers:STREAM_HEADERS});
}
type PreparedGeneration=Awaited<ReturnType<typeof prepareGeneration>>;
async function runGeneration(session:GenerationSession,storyId:string,prepared:PreparedGeneration){
 const emit=(data:GenerationEvent)=>emitGeneration(session,data);let settlement;let text="",finishReason="stop",reasoned=false,probabilityError:"PROBABILITY_DATA_INVALID"|undefined;const tokenProbabilities:TokenProbability[]=[];
 try{
  const source=resolvedDocument(storyId,prepared.baseNodeId),{provider}=resolveModel(prepared.modelRef);session.baseDocument=source;
  // A retry continues from the version before the reply it replaces, so the editor is sent that text to stream the new reply onto.
  // The built prompt stays on the server: it is the size of the story and holds hidden lore; the context route serves a redacted copy.
  emit({type:"meta",requestId:prepared.requestId,nodeId:prepared.nodeId,responseSettings:prepared.responseSettings,...(prepared.baseNodeId!==prepared.inputNodeId?{baseDocument:source}:{})});
  const meter=proseMeter(prepared.model),{continueToSentence,normalOutputLimit,extraReservation,toolReservation}=prepared.responseSettings,before=paragraphBefore(textStudioSchema.nodeFromJSON(source),prepared.insertionPoint),restated=restatementTrimmer(before),reopened=reopenedQuoteTrimmer(before,()=>documentText(source)),joinProse=paragraphJoiner(before),joinTokens=tokenParagraphJoiner(before),tools=new Set<string>(prepared.tools),toolEvents:ToolEvent[]=[],toolTurns:Array<{assistant:string;result:string}>=[];
  // Where the story text stops: at Output Length, or the first sentence end after it within the extra reservation. Without tools the
  // provider's limit already cuts plain replies; with tools the request also carries the tool room, so the cut is made here instead.
  const proseCut=(candidate:string):{at:number;reason:"sentence"|"length"}|null=>{
   if(!continueToSentence&&!tools.size)return null;
   const soft=meter.cutoff(candidate,normalOutputLimit);if(soft===null)return null;
   if(!continueToSentence)return{at:soft,reason:"length"};
   const boundary=sentenceBoundaryAfter(candidate,soft);if(boundary!==null)return{at:boundary,reason:"sentence"};
   const hard=tools.size?meter.cutoff(candidate,normalOutputLimit+extraReservation):null;return hard===null?null:{at:hard,reason:"length"};
  };
  let request=prepared.request,parsedCalls=false;
  try{for(;;){
   const parser=tools.size?new ToolStreamParser(tools):null;let roundText="",cut:{reason:"sentence"|"length";overflow:string}|null=null,overran=false;
   // Story text passes the restatement trimmer first, which holds the reply's start back while it may still be repeating the end of the story, then the
   // reopened-quote trimmer, which holds it while it may be opening a quotation the story already has open.
   const handleProse=(raw:string,tokenProbabilitiesForChunk?:TokenProbability[],chunkProbabilityError?:"PROBABILITY_DATA_INVALID")=>addProse(reopened.push(restated.push(raw,tokenProbabilitiesForChunk)),chunkProbabilityError);
   const addProse=(released:ReleasedProse|null,chunkProbabilityError?:"PROBABILITY_DATA_INVALID")=>{
    if(!released){if(chunkProbabilityError)probabilityError=chunkProbabilityError;return null}
    let deltaText=released.text,tokenProbabilitiesForChunk=released.records,reached:typeof cut=null;
    if(toolTurns.length&&!roundText&&deltaText&&text&&!/\s$/.test(text)&&!/^[\s.,;:!?'"”’)]/.test(deltaText))deltaText=` ${deltaText}`;
    if(released.attached){joinProse.attach();joinTokens.attach()}
    deltaText=joinProse(deltaText);if(tokenProbabilitiesForChunk)tokenProbabilitiesForChunk=joinTokens(tokenProbabilitiesForChunk);
    if(deltaText){const candidate=text+deltaText,limit=proseCut(candidate);if(limit){const end=Math.max(text.length,limit.at);reached={reason:limit.reason,overflow:candidate.slice(end)};deltaText=candidate.slice(text.length,end)}}
    text+=deltaText;roundText+=deltaText;const probabilityStart=tokenProbabilities.length;if(tokenProbabilitiesForChunk)tokenProbabilities.push(...tokenProbabilitiesForChunk);if(reached){const retained=probabilityPrefix(tokenProbabilities,text);tokenProbabilities.splice(0,tokenProbabilities.length,...retained);}if(chunkProbabilityError)probabilityError=chunkProbabilityError;const emittedProbabilities=tokenProbabilities.slice(probabilityStart);
    if(deltaText||emittedProbabilities.length||chunkProbabilityError)emit({type:"delta",text:deltaText,...(emittedProbabilities.length?{tokenProbabilities:emittedProbabilities}:{}),...(chunkProbabilityError?{probabilityError:chunkProbabilityError}:{})});
    return reached;
   };
   for await(const chunk of provider.stream(request,session.controller.signal)){
    if(chunk.type!=="delta"){if(!cut)finishReason=chunk.finishReason;reasoned||=Boolean(chunk.reasoning);continue}
    const prose=parser?parser.push(chunk.text):chunk.text;
    // Once the story text is cut only a tool block may follow, such as a closing question; more story text ends the reply.
    // Tool stream parsing buffers/strips fence blocks, so raw token probabilities cannot align with prose and must not leak hidden notes.
    if(cut){if(/\S/.test(prose)){overran=true;break}}
    else if((cut=handleProse(prose,parser?undefined:chunk.tokenProbabilities,parser?undefined:chunk.probabilityError))&&(!parser||/\S/.test(cut.overflow))){overran=true;break}
    if(parser?.ended)break;
   }
   const tail=parser&&!overran?parser.finish():"";if(tail&&!cut)cut=handleProse(tail);
   // This round's story text is over, so what the trimmers still hold goes out now; a round with no story text yet leaves them waiting for the next.
   if(!cut)cut=addProse(reopened.push(restated.finish()));
   if(!cut)cut=addProse(reopened.finish());
   if(cut)finishReason=cut.reason;
   if(!parser)break;
   parsedCalls||=parser.calls.length>0;
   for(const call of parser.calls){if(call.name==="note"&&tools.has("note")&&call.body)toolEvents.push({type:"note",text:call.body});if(call.name==="question"&&tools.has("question")){const question=parseQuestion(call.body);if(question)toolEvents.push({type:"question",...question});}}
   const last=parser.calls.at(-1);
   if(!parser.ended||!last)break;
   if(last.name==="question"){finishReason="question";break}
   // A system tool called after the story text is used up has nothing left to inform.
   if(cut||!SYSTEM_TOOLS.has(last.name)||toolTurns.length>=MAX_TOOL_ROUNDS||session.stopped)break;
   const name=last.name as "web-search"|"system-info",input=name==="web-search"?last.body.split("\n")[0].trim():"";emit({type:"tool",name,input});
   const result=name==="web-search"?await webSearch(webSearchConfig(),input,session.controller.signal):systemInfo(prepared.model.label||prepared.model.id);
   // Rounds share one story budget: the continuation gets only the story text that is left, plus its own tool room.
   const left=Math.max(1,normalOutputLimit-meter.count(text.trimEnd()));
   toolEvents.push({type:"tool",name,input,result});toolTurns.push({assistant:parser.raw,result:`[Result of ts-${name}]\n${result}\n\nContinue the story exactly where you stopped, in about ${wordsFor(left)} more words. Do not repeat anything already written.`});
   request={...prepared.request,settings:{...prepared.request.settings,outputLimit:left+extraReservation+toolReservation},messages:continuationMessages(prepared.request.messages,toolTurns)};
  }}catch(error){if(!session.stopped)throw error;}
  if(parsedCalls)text=text.replace(/\s+$/,"");
  if(session.stopped)finishReason=session.stopReason==="timeout"?"timeout":"stopped";
  const asked=toolEvents.some((event)=>event.type==="question");
  if(!text&&!asked){const limited=!session.stopped&&finishReason==="length",code=session.stopped?"STOPPED_EMPTY":limited?"OUTPUT_LIMIT_EXHAUSTED":"EMPTY_OUTPUT",message=session.stopped?"Generation stopped before output":limited?(reasoned?"The model spent its whole output budget on hidden reasoning before writing story text. Set Thinking to Off or Low in the AI settings, or increase Output Length.":"The model used its output token budget before returning story text. Increase Output Length in Generation settings."):"Provider returned no text";emit({type:"error",code,message});settlement={status:session.stopped?"stopped" as const:"failed" as const,message};return;}
  // A reply ended by force after running far past its limit has already told its clients so; it saves nothing.
  if(session.finished)return;
  const probabilityText=tokenProbabilities.length?canonicalProbabilityText(tokenProbabilities):null,probabilitiesComplete=Boolean(tokenProbabilities.length&&!probabilityError&&probabilityText===text),metadata={finishReason,probabilityVersion:1,tokenProbabilities,probabilitiesComplete,...(probabilityError?{probabilityError}:{}),...(toolEvents.length?{toolEvents}:{}),...(prepared.replacesNodeId?{replacesNodeId:prepared.replacesNodeId}:{})},{document,steps}=appendGeneration(source,text,prepared.nodeId,prepared.insertionPoint),saved=saveNode(storyId,expectedRevision(storyId,prepared),{nodeId:prepared.nodeId,parentId:prepared.baseNodeId,kind:"generation",steps,document,requestId:prepared.requestId,metadata,context:prepared.context,documentText:documentText(document)}),snapshot={story:saved.story,document:saved.document,nodes:saved.nodes};scheduleSummaries(storyId);emit({type:"done",requestId:prepared.requestId,nodeId:prepared.nodeId,snapshot,finishReason,metadata});settlement={status:session.stopped?"stopped" as const:"completed" as const,value:snapshot};
 }catch(error){const message=error instanceof Error?error.message:"Generation failed";emit({type:"error",code:"GENERATION_FAILED",message,partialText:text||undefined});settlement={status:"failed" as const,message,value:text||undefined};}finally{finishGeneration(session,settlement??{status:"failed",message:"Generation ended unexpectedly"});}
}
// Attaches to a reply, to follow it after the connection dropped or watch one another device started. It never starts a reply.
export async function GET(request:NextRequest,{params}:{params:Promise<{storyId:string}>}){const storyId=(await params).storyId,requestId=request.nextUrl.searchParams.get("requestId")??"";if(!z.string().uuid().safeParse(requestId).success)return eventResponse({type:"error",code:"INVALID_REQUEST",message:"Invalid generation request"},400);return knownRequest(storyId,requestId)??eventResponse({type:"error",code:"GENERATION_NOT_FOUND",message:"This reply is no longer being written"},404);}
export async function DELETE(request:NextRequest,{params}:{params:Promise<{storyId:string}>}){let body;try{body=z.object({requestId:z.string().uuid()}).parse(await request.json())}catch{return NextResponse.json({error:"Invalid stop request"},{status:400})}const storyId=(await params).storyId,settled=await stopGeneration(storyId,body.requestId);if(settled)return NextResponse.json(settled);const completed=findRequestNode(body.requestId);if(completed?.storyId===storyId)return NextResponse.json({status:"completed",value:storySnapshot(storyId)});if(completed)return NextResponse.json({error:"Request ID belongs to another story"},{status:409});const ended=recentGeneration(body.requestId);if(ended?.storyId===storyId)return NextResponse.json(ended.settlement);return NextResponse.json({error:"Generation request not found"},{status:404});}
