import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { readSseEvents } from "@/lib/ai/sse";

const providerCalls=vi.hoisted(()=>({count:0,lastOutputLimit:0}));
vi.mock("@/lib/ai/provider",async(importOriginal)=>{
 const actual=await importOriginal<typeof import("@/lib/ai/provider")>();
 const provider={listModels:()=>[actual.demoModel],async *stream(request:import("@/lib/ai/provider").GenerationRequest){providerCalls.count++;providerCalls.lastOutputLimit=request.settings.outputLimit??0;if(request.settings.temperature===0.42){yield{type:"delta" as const,text:"One two. Extra unfinished"};yield{type:"finish" as const,finishReason:"length"};return}yield{type:"delta" as const,text:"Ca",tokenProbabilities:[{text:"C",bytes:[67],logprob:-.1},{text:"a",bytes:[97],logprob:-.2,alternatives:[{text:"o",bytes:[111],logprob:-1.1}]}]};yield{type:"delta" as const,text:"fé",tokenProbabilities:[{text:"f",bytes:[102],logprob:-.3},{text:"partial",bytes:[195],logprob:-.4}]};yield{type:"delta" as const,text:"",tokenProbabilities:[{text:"partial",bytes:[169],logprob:-.5}]};yield{type:"finish" as const,finishReason:"stop"}}};
 return{...actual,resolveModel:()=>({provider,model:actual.demoModel})};
});

declare global{var textStudioDb:Database.Database|undefined}
const documentWith=(text:string)=>({type:"doc",content:[{type:"paragraph",content:[{type:"text",text}]}]});

describe("probability generation lifecycle",()=>{
 let directory="";
 afterEach(()=>{globalThis.textStudioDb?.close();delete globalThis.textStudioDb;delete process.env.DATABASE_URL;providerCalls.count=0;providerCalls.lastOutputLimit=0;vi.resetModules();if(directory)rmSync(directory,{recursive:true,force:true})});
 it("forwards, persists, and replays ordered provider probability records",async()=>{
  directory=mkdtempSync(path.join(tmpdir(),"text-studio-probability-"));process.env.DATABASE_URL=`file:${path.join(directory,"generation.sqlite")}`;
  const stories=await import("@/db/repositories/stories"),route=await import("@/app/api/stories/[storyId]/generate/route");let story=stories.createStory({title:"Probability generation"});story=stories.commitDocument(story.id,story.revision,documentWith("Prompt")).story;
  const requestId=crypto.randomUUID(),body={requestId,expectedRevision:story.revision,baseNodeId:story.currentNodeId,kind:"generation"},request=()=>new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const response=await route.POST(request(),{params:Promise.resolve({storyId:story.id})}),events=[];for await(const record of readSseEvents(response.body!))events.push(JSON.parse(record.data));
  expect(events.filter((event)=>event.type==="delta")).toHaveLength(3);
  const node=stories.getNodes(story.id).find((candidate)=>candidate.requestId===requestId)!;
  expect(node.generationMetadataJson&&JSON.parse(node.generationMetadataJson)).toMatchObject({probabilityVersion:1,probabilitiesComplete:true,tokenProbabilities:[{text:" C"},{text:"a"},{text:"f"},{bytes:[195]},{bytes:[169]}]});
  expect(providerCalls.count).toBe(1);
  const replay=await route.POST(request(),{params:Promise.resolve({storyId:story.id})}),replayed=[];for await(const record of readSseEvents(replay.body!))replayed.push(JSON.parse(record.data));
  expect(replayed.at(-1).snapshot.nodes.find((candidate:{id:string})=>candidate.id===node.id).generationMetadata.probabilitiesComplete).toBe(true);
  expect(providerCalls.count).toBe(1);
 });
 it("reserves one request and stops at the first complete sentence after the normal cap",async()=>{
  directory=mkdtempSync(path.join(tmpdir(),"text-studio-sentence-"));process.env.DATABASE_URL=`file:${path.join(directory,"generation.sqlite")}`;
  const settingsRepository=await import("@/db/repositories/ai-settings"),savedSettings=settingsRepository.getAppSettings();settingsRepository.updateAppSettings(savedSettings.revision,{...savedSettings.settings,ai:{...savedSettings.settings.ai,continueToSentence:true}});
  const stories=await import("@/db/repositories/stories"),route=await import("@/app/api/stories/[storyId]/generate/route");let story=stories.createStory({title:"Sentence continuation"});story=stories.updateStory(story.id,story.revision,{generationSettings:{outputLimit:1,temperature:0.42}});story=stories.commitDocument(story.id,story.revision,documentWith("Prompt")).story;
  const body={requestId:crypto.randomUUID(),expectedRevision:story.revision,baseNodeId:story.currentNodeId,kind:"generation"},response=await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),{params:Promise.resolve({storyId:story.id})});
  for await(const _record of readSseEvents(response.body!)){}
  const node=stories.getNodes(story.id).find((candidate)=>candidate.requestId===body.requestId)!,metadata=JSON.parse(node.generationMetadataJson!);
  expect((await import("@/lib/editor/history")).documentText(stories.resolvedDocument(story.id))).toContain("One two. ");
  expect((await import("@/lib/editor/history")).documentText(stories.resolvedDocument(story.id))).not.toContain("Extra unfinished");
  expect(metadata.finishReason).toBe("sentence");
  expect(providerCalls).toMatchObject({count:1,lastOutputLimit:41});
 });
});
