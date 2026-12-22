import type Database from "better-sqlite3";
import type * as AiProvider from "@/lib/ai/provider";
import type { GenerationRequest } from "@/lib/ai/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { readSseEvents } from "@/lib/ai/sse";

const state=vi.hoisted(()=>({replies:[] as string[],requests:[] as GenerationRequest[],streamed:[] as number[]}));
vi.mock("@/lib/ai/provider",async(importOriginal)=>{
 const actual=await importOriginal<typeof AiProvider>();
 return{...actual,resolveModel:()=>({model:actual.demoModel,provider:{listModels:()=>[actual.demoModel],async *stream(request:GenerationRequest){const reply=state.replies[Math.min(state.requests.length,state.replies.length-1)];state.requests.push(request);state.streamed.push(0);for(const piece of reply.match(/[\s\S]{1,5}/g)!){state.streamed[state.streamed.length-1]+=piece.length;yield{type:"delta" as const,text:piece}}yield{type:"finish" as const,finishReason:"stop"}}}})};
});
declare global{var textStudioDb:Database.Database|undefined}
const documentWith=(text:string)=>({type:"doc",content:[{type:"paragraph",content:[{type:"text",text}]}]});
const allTools={questions:true,notes:true,systemInfo:true,webSearch:false};

describe("tool room",()=>{
 let directory="";
 afterEach(()=>{globalThis.textStudioDb?.close();delete globalThis.textStudioDb;vi.unstubAllEnvs();vi.resetModules();state.requests.length=0;state.streamed.length=0;if(directory)rmSync(directory,{recursive:true,force:true})});
 const setup=async(outputLimit:number,tools:Record<string,unknown>|undefined,replies:string[])=>{
  state.replies=replies;directory=mkdtempSync(path.join(tmpdir(),"text-studio-tool-room-"));vi.stubEnv("DATABASE_URL",`file:${path.join(directory,"room.sqlite")}`);
  const stories=await import("@/db/repositories/stories"),route=await import("@/app/api/stories/[storyId]/generate/route"),{documentText}=await import("@/lib/editor/history");
  let story=stories.createStory({title:"Room"});story=stories.updateStory(story.id,story.revision,{generationSettings:{outputLimit},...(tools?{contextSettings:{tools}}:{})});story=stories.commitDocument(story.id,story.revision,documentWith("Prompt")).story;
  const current=stories.getStory(story.id)!,response=await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:current.revision,baseNodeId:current.currentNodeId,kind:"generation"})}),{params:Promise.resolve({storyId:story.id})}),events=[];
  for await(const record of readSseEvents(response.body!))events.push(JSON.parse(record.data));
  return{done:events.at(-1),text:documentText(stories.resolvedDocument(story.id))};
 };

 it("gives tool blocks their own room and holds the story text to Output Length",async()=>{
  const {done,text}=await setup(5,allTools,["One two.\n```ts-note\nShe hid the key.\n```\nthree four five six seven eight nine ten eleven twelve."]);
  expect(state.requests[0].settings.outputLimit).toBe(155);
  expect(state.requests[0].messages[0].content).toContain("about 5 words of story");
  expect(text).toBe("Prompt One two. three four");
  expect(done.metadata.finishReason).toBe("length");
  // The note came before the cut, so it is kept even though the reply was stopped.
  expect(done.metadata.toolEvents).toEqual([{type:"note",text:"She hid the key."}]);
  // Story text past the cut ends the reply instead of streaming on through the tool room.
  expect(state.streamed[0]).toBeLessThan(85);
 });

 it("lets a question follow the cut",async()=>{
  const {done,text}=await setup(3,allTools,["Short line.\n```ts-question\nGo on?\n1. Yes\n2. No\n```"]);
  expect(text).toBe("Prompt Short line.");
  expect(done.metadata.finishReason).toBe("question");
  expect(done.metadata.toolEvents).toEqual([{type:"question",question:"Go on?",options:["Yes","No"]}]);
 });

 it("shares the story budget across tool rounds",async()=>{
  const {done,text}=await setup(10,{...allTools,room:40},["She looked up.\n```ts-system-info\n```","The moon was full and bright over the quiet harbor town."]);
  expect(state.requests[0].settings.outputLimit).toBe(50);
  // " She looked up." is four tokens, so six are left for the continuation.
  expect(state.requests[1].settings.outputLimit).toBe(46);
  expect(state.requests[1].messages.at(-1)!.content).toContain("in about 5 more words");
  expect(text).toBe("Prompt She looked up. The moon was full and bright");
  expect(done.metadata.toolEvents.map((event:{type:string})=>event.type)).toEqual(["tool"]);
 });

 it("does not run a system tool once the story text is used up",async()=>{
  await setup(3,allTools,["Short line.\n```ts-system-info\n```","never"]);
  expect(state.requests).toHaveLength(1);
 });

 it("leaves replies without tools to the provider's limit",async()=>{
  const {text}=await setup(5,undefined,["One two three four five six seven."]);
  expect(state.requests[0].settings.outputLimit).toBe(5);
  expect(state.requests[0].messages[0].content).not.toContain("## Tools");
  expect(text).toBe("Prompt One two three four five six seven.");
 });
});
