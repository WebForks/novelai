import type Database from "better-sqlite3";
import type * as AiProvider from "@/lib/ai/provider";
import type { GenerationRequest } from "@/lib/ai/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { readSseEvents } from "@/lib/ai/sse";

const calls=vi.hoisted(()=>({requests:[] as GenerationRequest[]}));
vi.mock("@/lib/ai/provider",async(importOriginal)=>{
 const actual=await importOriginal<typeof AiProvider>();
 const replies=["She looked up.\n```ts-system-info\n```\nTEXT AFTER THE CALL","The moon was full.\n```ts-note\nShe is lying about the key.\n```\n```ts-question\nFollow her?\n1. Yes\n2. Not yet\n```\nTEXT AFTER THE QUESTION","She walked on."];
 return{...actual,resolveModel:()=>({model:actual.demoModel,provider:{listModels:()=>[actual.demoModel],async *stream(request:GenerationRequest){const reply=replies[Math.min(calls.requests.length,replies.length-1)];calls.requests.push(request);for(const piece of reply.match(/[\s\S]{1,5}/g)!)yield{type:"delta" as const,text:piece};yield{type:"finish" as const,finishReason:"stop"}}}})};
});
declare global{var textStudioDb:Database.Database|undefined}
const documentWith=(text:string)=>({type:"doc",content:[{type:"paragraph",content:[{type:"text",text}]}]});

describe("tool calls during generation",()=>{
 let directory="";
 afterEach(()=>{globalThis.textStudioDb?.close();delete globalThis.textStudioDb;vi.unstubAllEnvs();vi.resetModules();calls.requests.length=0;if(directory)rmSync(directory,{recursive:true,force:true})});
 it("answers system tools, keeps notes and questions out of the story, and feeds notes back",async()=>{
  directory=mkdtempSync(path.join(tmpdir(),"text-studio-tools-"));vi.stubEnv("DATABASE_URL",`file:${path.join(directory,"tools.sqlite")}`);
  const stories=await import("@/db/repositories/stories"),route=await import("@/app/api/stories/[storyId]/generate/route"),{documentText}=await import("@/lib/editor/history");
  let story=stories.createStory({title:"Tools"});story=stories.updateStory(story.id,story.revision,{contextSettings:{tools:{questions:true,notes:true,systemInfo:true,webSearch:false}}});story=stories.commitDocument(story.id,story.revision,documentWith("Prompt")).story;
  const run=async(extra:Record<string,unknown>={})=>{const current=stories.getStory(story.id)!,response=await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:current.revision,baseNodeId:current.currentNodeId,kind:"generation",...extra})}),{params:Promise.resolve({storyId:story.id})}),events=[];for await(const record of readSseEvents(response.body!))events.push(JSON.parse(record.data));return events};
  const events=await run(),done=events.at(-1);
  expect(done.type).toBe("done");
  expect(events.some((event)=>event.type==="tool"&&event.name==="system-info")).toBe(true);
  const text=documentText(stories.resolvedDocument(story.id));
  expect(text).toContain("Prompt She looked up. The moon was full.");
  expect(text).not.toMatch(/ts-|TEXT AFTER|Follow her/);
  expect(done.metadata.finishReason).toBe("question");
  expect(done.metadata.toolEvents.map((event:{type:string})=>event.type)).toEqual(["tool","note","question"]);
  expect(done.metadata.toolEvents[2]).toEqual({type:"question",question:"Follow her?",options:["Yes","Not yet"]});
  expect(calls.requests[0].messages[0].content).toContain("### system-info");
  const followUp=calls.requests[1].messages;
  expect(followUp.at(-2)).toMatchObject({role:"assistant"});expect(followUp.at(-2)!.content).toContain("```ts-system-info");
  expect(followUp.at(-1)!.content).toContain("[Result of ts-system-info]");
  await run({choice:{question:"Follow her?",answer:"Yes"}});
  const third=calls.requests[2].messages;
  expect(third.find((message)=>message.role==="user")!.content).toContain("[Private notes]\n- She is lying about the key.");
  expect(third.at(-1)).toMatchObject({role:"user"});
  expect(third.at(-1)!.content).toContain("[The reader answered your question \"Follow her?\": Yes]");
  const tools=(settings:Record<string,boolean>)=>{const current=stories.getStory(story.id)!;stories.updateStory(story.id,current.revision,{contextSettings:{...current.contextSettings,tools:{questions:false,notes:false,systemInfo:false,webSearch:false,...settings}}})};
  const sent=(index:number)=>calls.requests[index].messages.map((message)=>message.content).join("\n");
  // A tool that is off sends neither its instructions nor, for notes, the notes already kept.
  tools({questions:true,systemInfo:true});await run();
  expect(sent(3)).toContain("### question");expect(sent(3)).not.toContain("### note");expect(sent(3)).not.toContain("[Private notes]\n-");
  tools({});await run();
  expect(sent(4)).not.toContain("## Tools");expect(sent(4)).not.toContain("[Private notes]\n-");
  // A note is edited or deleted in the reply that wrote it, and later sends carry the change; a stale copy of the list can do neither.
  tools({notes:true});
  const history=await import("@/app/api/stories/[storyId]/history/route"),{branchNoteEntries}=await import("@/lib/tools/calls");
  const notes=()=>{const snapshot=stories.storySnapshot(story.id);return branchNoteEntries(snapshot.nodes.map((node)=>({id:node.id,parentId:node.parentId,metadata:node.generationMetadata})),snapshot.story.currentNodeId)};
  const post=(body:Record<string,unknown>)=>history.POST(new NextRequest(`http://localhost/api/stories/${story.id}/history`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:stories.getStory(story.id)!.revision,...body})}),{params:Promise.resolve({storyId:story.id})});
  const eventsOf=async(response:Response,nodeId:string)=>(await response.json()).nodes.find((node:{id:string})=>node.id===nodeId).generationMetadata.toolEvents;
  const [note]=notes();
  expect(note.text).toBe("She is lying about the key.");
  expect((await post({editNote:note,replacement:"  "})).status).toBe(400);
  const edited=await post({editNote:note,replacement:" She is lying about the key, and the map. "});expect(edited.status).toBe(200);
  expect((await eventsOf(edited,note.nodeId))[note.eventIndex]).toEqual({type:"note",text:"She is lying about the key, and the map."});
  expect((await post({editNote:note,replacement:"Something else."})).status).toBe(404);
  await run();
  expect(sent(5)).toContain("[Private notes]\n- She is lying about the key, and the map.");
  const [current]=notes(),removed=await post({deleteNote:current});expect(removed.status).toBe(200);
  expect((await eventsOf(removed,current.nodeId)).map((event:{type:string})=>event.type)).toEqual(["tool","question"]);
  expect((await post({deleteNote:current})).status).toBe(404);
  await run();
  expect(sent(6)).toContain("### note");expect(sent(6)).not.toContain("[Private notes]\n-");
 });
});
