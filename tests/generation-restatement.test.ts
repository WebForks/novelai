import type Database from "better-sqlite3";
import type * as AiProvider from "@/lib/ai/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { readSseEvents } from "@/lib/ai/sse";

const model=vi.hoisted(()=>({replies:[] as string[]}));
vi.mock("@/lib/ai/provider",async(importOriginal)=>{
 const actual=await importOriginal<typeof AiProvider>();
 return{...actual,resolveModel:()=>({model:actual.demoModel,provider:{listModels:()=>[actual.demoModel],async *stream(){const reply=model.replies.shift()??"";for(const piece of reply.match(/[\s\S]{1,5}/g)??[])yield{type:"delta" as const,text:piece};yield{type:"finish" as const,finishReason:"stop"}}}})};
});
declare global{var textStudioDb:Database.Database|undefined}
const documentWith=(text:string)=>({type:"doc",content:[{type:"paragraph",content:[{type:"text",text}]}]});

describe("a reply that repeats the end of the story",()=>{
 let directory="";
 afterEach(()=>{globalThis.textStudioDb?.close();delete globalThis.textStudioDb;vi.unstubAllEnvs();vi.resetModules();model.replies.length=0;if(directory)rmSync(directory,{recursive:true,force:true})});
 const generate=async(storyText:string,tools:Record<string,boolean>,replies:string[])=>{
  directory=mkdtempSync(path.join(tmpdir(),"text-studio-restatement-"));vi.stubEnv("DATABASE_URL",`file:${path.join(directory,"restatement.sqlite")}`);model.replies.push(...replies);
  const stories=await import("@/db/repositories/stories"),route=await import("@/app/api/stories/[storyId]/generate/route"),{documentText}=await import("@/lib/editor/history");
  let story=stories.createStory({title:"Restatement"});story=stories.updateStory(story.id,story.revision,{contextSettings:{tools:{questions:false,webSearch:false,...tools}}});story=stories.commitDocument(story.id,story.revision,documentWith(storyText)).story;
  const response=await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:story.revision,baseNodeId:story.currentNodeId,kind:"generation"})}),{params:Promise.resolve({storyId:story.id})});
  const events=[];for await(const record of readSseEvents(response.body!))events.push(JSON.parse(record.data));
  const streamed=events.filter((event)=>event.type==="delta").map((event)=>event.text).join("");
  return{done:events.at(-1),streamed,text:documentText(stories.resolvedDocument(story.id))};
 };
 it("continues after the reader's last word instead of repeating the unfinished sentence",async()=>{
  const {done,streamed,text}=await generate("Clara holds her breath behind the curtain to keep quiet.  Mara steps in ",{notes:true,systemInfo:false},["Mara steps into the hallway as Owen locks the heavy oak door behind him.\n```ts-note\nClara still has the spare key.\n```"]);
  expect(done.type).toBe("done");
  expect(text).toBe("Clara holds her breath behind the curtain to keep quiet.  Mara steps in the hallway as Owen locks the heavy oak door behind him.");
  expect(streamed.trimEnd()).toBe("the hallway as Owen locks the heavy oak door behind him.");
 });
 it("finishes a word the reader left unfinished, without tools",async()=>{
  const {text}=await generate("She lifts the lantern. Mara steps in",{notes:false,systemInfo:false},["Mara steps into the hallway."]);
  expect(text).toBe("She lifts the lantern. Mara steps into the hallway.");
 });
 it("goes on with a line of dialogue the story stops inside instead of opening a new quotation",async()=>{
  const {text}=await generate("There is no shortcut. Owen smiles as he says \"You are free to search the archive just,",{notes:false,systemInfo:false},["\"No lanterns and no keys.\""]);
  expect(text).toBe("There is no shortcut. Owen smiles as he says \"You are free to search the archive just, no lanterns and no keys.\"");
 });
 it("still drops the repeat when the story text only starts after a tool result",async()=>{
  const {text}=await generate("She lifts the lantern. Mara steps in",{notes:false,systemInfo:true},["```ts-system-info\n```","Mara steps into the hallway."]);
  expect(text).toBe("She lifts the lantern. Mara steps into the hallway.");
 });
});
