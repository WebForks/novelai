import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStory } from "@/db/repositories/stories";
import { resolveModel } from "@/lib/ai/provider";
import { tokenizerForModel } from "@/lib/ai/tokenizer";
import { cleanRewrite, joinRewriteParts, paragraphCount, rewriteActions, rewriteMessages, rewriteParts } from "@/lib/rewrite/actions";

// A passage of up to 500k characters is accepted; it is rewritten in parts, and whether each part fits is decided below against the model's context.
const schema=z.object({actionId:z.string().min(1),levelId:z.string().min(1),text:z.string().trim().min(1).max(500_000)}).strict();
// Parts are rewritten this many at a time. A 7,822-word scene in 8 parts took about 8 minutes 4 at a time with Refuseless and under 3 all at once.
const encoder=new TextEncoder(),KEEP_ALIVE=encoder.encode(": keep-alive\n\n"),KEEP_ALIVE_MS=15_000,PARALLEL_PARTS=8,PART_TIMEOUT_MS=10*60_000;

async function inParallel<T,R>(items:T[],limit:number,work:(item:T)=>Promise<R>){
 const results:R[]=new Array(items.length);let next=0;
 await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(next<items.length){const index=next++;results[index]=await work(items[index])}}));
 return results;
}

// The passage is rewritten on its own, with the story's model and the level's prompt as the instruction, plus a fixed rule that keeps its paragraph count.
// A long passage is rewritten in parts, a few at a time, so the model keeps to the length target; see rewriteParts.
export async function POST(request:NextRequest,{params}:{params:Promise<{storyId:string}>}){
 let body:z.infer<typeof schema>;
 try{body=schema.parse(await request.json())}
 catch(cause){
  const textIssue=cause instanceof z.ZodError&&cause.issues.every((issue)=>issue.path[0]==="text");
  const tooLong=textIssue&&cause instanceof z.ZodError&&cause.issues.some((issue)=>issue.code==="too_big");
  return NextResponse.json({error:tooLong?"Selected passage is too long to rewrite at once.":textIssue?"The selection has no story text to rewrite.":"Invalid rewrite request"},{status:400});
 }
 try{
  const storyId=(await params).storyId,story=getStory(storyId);
  if(!story)return NextResponse.json({error:"Story not found"},{status:404});
  const level=rewriteActions(story.contextSettings).find((action)=>action.id===body.actionId)?.levels.find((item)=>item.id===body.levelId);
  if(!level)return NextResponse.json({error:"Rewrite option not found"},{status:404});
  const {provider,model}=resolveModel({connectionId:story.connectionId??null,modelId:story.modelId}),tokenizer=tokenizerForModel(model);
  const configured=Number((story.contextSettings as {maxContextTokens?:unknown}|undefined)?.maxContextTokens);
  const contextLimit=Math.min(model.contextTokens,configured>0?configured:model.contextTokens);
  // Each part's reply needs room in the context beside it; a part that leaves none would only fail at the backend.
  const parts=await inParallel(rewriteParts(body.text),PARALLEL_PARTS,async(part)=>{
   const messages=rewriteMessages(level,part.text),input=await tokenizer.countRequest({kind:"rewrite",model,messages,settings:{}},request.signal);
   return{part,messages,room:contextLimit-input.count};
  });
  if(parts.some(({room})=>room<=0))return NextResponse.json({error:"This passage is too long for the model's context. Select a shorter passage."},{status:400});
  // A long passage can take minutes, and a proxy such as Cloudflare drops a request that sends nothing for 100 seconds. So the answer is an event stream:
  // a keep-alive comment right away and every 15 seconds while the model writes, progress as each part of a long passage is done, then one event with the result or the error.
  let closed=false;const abort=new AbortController(),stop=()=>{closed=true;abort.abort()};
  if(request.signal.aborted)stop();else request.signal.addEventListener("abort",stop);
  const stream=new ReadableStream<Uint8Array>({
   async start(out){
    const send=(chunk:Uint8Array)=>{try{out.enqueue(chunk)}catch{}},timer=setInterval(()=>send(KEEP_ALIVE),KEEP_ALIVE_MS);(timer as {unref?:()=>void}).unref?.();send(KEEP_ALIVE);
    const progress=(done:number)=>{if(parts.length>1)send(encoder.encode(`event: progress\ndata: ${JSON.stringify({done,total:parts.length})}\n\n`))};
    try{
     let done=0,truncated=false;progress(0);
     const outputs=await inParallel(parts,PARALLEL_PARTS,async({part,messages,room})=>{
      // A reply with a different paragraph count is asked for once more before it is shown with a warning.
      let text="",finishReason="";
      for(let attempt=0;attempt<2;attempt++){
       let output="";finishReason="";
       for await(const chunk of provider.stream({kind:"rewrite",model,messages,settings:{temperature:.5,outputLimit:Math.min(model.maxOutputTokens,room)}},AbortSignal.any([abort.signal,AbortSignal.timeout(PART_TIMEOUT_MS)]))){if(chunk.type==="delta")output+=chunk.text;else finishReason=chunk.finishReason}
       text=cleanRewrite(output,part.text);
       if(!text||finishReason==="length"||paragraphCount(text)===paragraphCount(part.text))break;
      }
      if(!text)throw new Error(finishReason==="length"?"The model used its whole output budget before writing. Set Thinking to Off or Low, or select a shorter passage.":"The model returned no text.");
      if(finishReason==="length")truncated=true;
      progress(++done);
      return text;
     });
     send(encoder.encode(`data: ${JSON.stringify({text:joinRewriteParts(parts.map(({part})=>part),outputs),finishReason:truncated?"length":"stop"})}\n\n`));
    }catch(cause){if(!closed)send(encoder.encode(`data: ${JSON.stringify({error:cause instanceof Error?cause.message:"Rewrite failed"})}\n\n`))}
    // A failed part stops the others still running.
    finally{abort.abort();clearInterval(timer);request.signal.removeEventListener("abort",stop);try{out.close()}catch{}}
   },
   cancel(){stop()},
  });
  return new Response(stream,{headers:{"content-type":"text/event-stream","cache-control":"no-cache"}});
 }catch(cause){
  const message=cause instanceof Error?cause.message:"Rewrite failed";
  const status=message.startsWith("MODEL_UNAVAILABLE")?400:(cause instanceof DOMException&&cause.name==="AbortError")?499:502;
  return NextResponse.json({error:message},{status});
 }
}
