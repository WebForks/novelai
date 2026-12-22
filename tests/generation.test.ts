import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { readSseEvents } from "@/lib/ai/sse";

declare global{var textStudioDb:Database.Database|undefined}
const documentWith=(...paragraphs:string[])=>({type:"doc",content:paragraphs.map((text)=>({type:"paragraph",content:[{type:"text",text}]}))});
describe("generation lifecycle",()=>{let directory="";afterEach(()=>{globalThis.textStudioDb?.close();delete globalThis.textStudioDb;delete process.env.DATABASE_URL;vi.resetModules();if(directory)rmSync(directory,{recursive:true,force:true})});
 async function setup(){directory=mkdtempSync(path.join(tmpdir(),"text-studio-generation-"));process.env.DATABASE_URL=`file:${path.join(directory,"generation.sqlite")}`;const stories=await import("@/db/repositories/stories"),route=await import("@/app/api/stories/[storyId]/generate/route");let story=stories.createStory({title:"Generation"});const saved=stories.commitDocument(story.id,story.revision,documentWith("Mara opens the blue door."));story=saved.story;return{stories,route,story};}
 it("commits one node and returns it for a repeated request",async()=>{const{stories,route,story}=await setup(),requestId=crypto.randomUUID(),body={requestId,expectedRevision:story.revision,baseNodeId:story.currentNodeId,kind:"generation"};const request=new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),response=await route.POST(request,{params:Promise.resolve({storyId:story.id})});const events=[];for await(const record of readSseEvents(response.body!))events.push(JSON.parse(record.data));expect(events.at(-1)).toMatchObject({type:"done",requestId});expect(stories.getNodes(story.id).filter((node)=>node.requestId===requestId)).toHaveLength(1);const repeated=await route.POST(new NextRequest(request.url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),{params:Promise.resolve({storyId:story.id})});const repeatEvents=[];for await(const record of readSseEvents(repeated.body!))repeatEvents.push(JSON.parse(record.data));expect(repeatEvents).toHaveLength(1);expect(repeatEvents[0]).toMatchObject({type:"done",requestId});expect(stories.getNodes(story.id).filter((node)=>node.requestId===requestId)).toHaveLength(1);});
 it("stop before the first token leaves history unchanged",async()=>{const{stories,route,story}=await setup(),requestId=crypto.randomUUID(),body={requestId,expectedRevision:story.revision,baseNodeId:story.currentNodeId,kind:"generation"},response=await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),{params:Promise.resolve({storyId:story.id})}),stop=await route.DELETE(new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({requestId})}),{params:Promise.resolve({storyId:story.id})});expect((await stop.json()).status).toBe("stopped");for await(const _record of readSseEvents(response.body!)){}expect(stories.getNodes(story.id).filter((node)=>node.requestId===requestId)).toHaveLength(0);});
 it("rejects retired inline generation requests",async()=>{const{route,story}=await setup(),response=await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({requestId:crypto.randomUUID(),expectedRevision:story.revision,baseNodeId:story.currentNodeId,kind:"inline-generation"})}),{params:Promise.resolve({storyId:story.id})}),events=[];for await(const record of readSseEvents(response.body!))events.push(JSON.parse(record.data));expect(response.status).toBe(400);expect(events).toEqual([{type:"error",code:"INVALID_REQUEST",message:"Invalid generation request"}]);});
 it("keeps lore a key activated in recent sends active for the sticky send count",async()=>{
  const{stories,route,story}=await setup(),lore=await import("@/db/repositories/lorebook"),{loreEntrySchema}=await import("@/domain/models"),{prepareGeneration}=await import("@/lib/ai/prepare-generation");
  const keyed=stories.commitDocument(story.id,story.revision,documentWith("Mara climbs the lighthouse.")).story;
  lore.createLoreEntry(story.id,keyed.revision,loreEntrySchema.parse({name:"Lighthouse",keys:["lighthouse"],text:"The lighthouse is abandoned.",searchRange:60}));
  const before=stories.getStory(story.id)!,response=await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({requestId:crypto.randomUUID(),expectedRevision:before.revision,baseNodeId:before.currentNodeId,kind:"generation"})}),{params:Promise.resolve({storyId:story.id})});
  for await(const record of readSseEvents(response.body!))void record;
  const moved=stories.getStory(story.id)!,later=stories.commitDocument(story.id,moved.revision,documentWith("Mara climbs the lighthouse.","She walks a long way inland, past fields and farms and quiet villages.")).story;
  const trace=async()=>{const current=stories.getStory(story.id)!;return(await prepareGeneration(story.id,{expectedRevision:current.revision,baseNodeId:current.currentNodeId,kind:"generation"})).context.loreTrace.find((item)=>item.name==="Lighthouse")};
  expect(await trace()).toMatchObject({active:true,activationReason:"sticky",included:true});
  stories.updateStory(story.id,later.revision,{contextSettings:{loreActivation:{stickySends:0}}});
  expect(await trace()).toMatchObject({active:false});
 });
 it("builds the next prompt from the prompt cache state saved with the last generation, and a retry from the state before it",async()=>{
  const{stories,route,story}=await setup(),lore=await import("@/db/repositories/lorebook"),{loreEntrySchema}=await import("@/domain/models"),{prepareGeneration}=await import("@/lib/ai/prepare-generation");
  const keyed=stories.commitDocument(story.id,story.revision,documentWith("Mara climbs the lighthouse.")).story;
  lore.createLoreEntry(story.id,keyed.revision,loreEntrySchema.parse({name:"Lighthouse",keys:["lighthouse"],text:"The lighthouse is abandoned."}));
  lore.createLoreEntry(story.id,stories.getStory(story.id)!.revision,loreEntrySchema.parse({name:"Harbor",keys:["harbor"],text:"The harbor is frozen."}));
  const before=stories.getStory(story.id)!,response=await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({requestId:crypto.randomUUID(),expectedRevision:before.revision,baseNodeId:before.currentNodeId,kind:"generation"})}),{params:Promise.resolve({storyId:story.id})});
  for await(const record of readSseEvents(response.body!))void record;
  const generated=stories.getStory(story.id)!,saved=JSON.parse(stories.getNodes(story.id).find((node)=>node.id===generated.currentNodeId)!.contextSnapshotJson!);
  expect(saved.promptCache.status).toMatchObject({rebuilt:true,reasons:["first send"],poolEntries:1});
  stories.commitDocument(story.id,generated.revision,documentWith("Mara climbs the lighthouse.","She sees the harbor below."));
  const current=stories.getStory(story.id)!,next=await prepareGeneration(story.id,{expectedRevision:current.revision,baseNodeId:current.currentNodeId,kind:"generation"});
  expect(next.context.promptCache?.status).toMatchObject({rebuilt:false,poolEntries:1,inStoryEntries:1});
  const sent=next.request.messages[1].content;
  expect(sent.indexOf("The lighthouse is abandoned.")).toBeLessThan(sent.indexOf("***"));
  expect(sent.indexOf("The harbor is frozen.")).toBeGreaterThan(sent.indexOf("***"));
  const retry=await prepareGeneration(story.id,{expectedRevision:current.revision,baseNodeId:generated.currentNodeId!,kind:"retry"});
  expect(retry.request.messages).toEqual(saved.messages);
 });
 it("tells the model how the story's last sentence stops when the reply goes on inside it, and nothing when the reply starts a paragraph of its own or answers a side chat",async()=>{
  const{stories,story}=await setup(),{prepareGeneration}=await import("@/lib/ai/prepare-generation"),{DIALOGUE_CUE,SENTENCE_CUE}=await import("@/lib/context/continuation-cue");
  const sent=async(document:Record<string,unknown>,chat?:{systemPrompt:string;reserveTokens:number})=>{const current=stories.getStory(story.id)!,saved=stories.commitDocument(story.id,current.revision,document).story;return(await prepareGeneration(story.id,{expectedRevision:saved.revision,baseNodeId:saved.currentNodeId!,kind:"generation"},undefined,chat)).request.messages[1].content};
  const speech=documentWith("Mara opens the blue door.",`He then says "Let's get you out of this`);
  expect((await sent(speech)).endsWith(`He then says "Let's get you out of this\n\n${DIALOGUE_CUE}`)).toBe(true);
  expect((await sent(documentWith("Mara opens the blue door.","She checks herself in the mirror"))).endsWith(`She checks herself in the mirror\n\n${SENTENCE_CUE}`)).toBe(true);
  expect((await sent(documentWith("Mara opens the blue door."))).endsWith("Mara opens the blue door.")).toBe(true);
  const action={type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"Mara opens the blue"}]},{type:"adventureAction",attrs:{mode:"DO",open:false},content:[{type:"text",text:"You look inside"}]}]};
  expect((await sent(action)).endsWith("> You look inside")).toBe(true);
  expect((await sent({type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"Mara opens the blue"}]},{type:"paragraph"}]})).endsWith("Mara opens the blue\n")).toBe(true);
  expect(await sent(speech,{systemPrompt:"Answer questions about the story.",reserveTokens:200})).not.toContain(DIALOGUE_CUE);
 });
 it("keeps a reply when only settings changed while it streamed, and rejects it when the text changed",async()=>{
  const{stories,route,story}=await setup(),run=async(change:(storyId:string,revision:number)=>void)=>{const current=stories.getStory(story.id)!,requestId=crypto.randomUUID(),response=await route.POST(new NextRequest(`http://localhost/api/stories/${story.id}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({requestId,expectedRevision:current.revision,baseNodeId:current.currentNodeId,kind:"generation"})}),{params:Promise.resolve({storyId:story.id})});change(story.id,current.revision);const events=[];for await(const record of readSseEvents(response.body!))events.push(JSON.parse(record.data));return events.at(-1)};
  expect(await run((storyId,revision)=>stories.updateStory(storyId,revision,{generationSettings:{temperature:.7}}))).toMatchObject({type:"done"});
  expect(await run((storyId,revision)=>stories.commitDocument(storyId,revision,documentWith("Someone rewrote the story.")))).toMatchObject({type:"error",message:"REVISION_CONFLICT"});
 });
});
