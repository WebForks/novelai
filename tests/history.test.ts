import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

declare global{var textStudioDb:Database.Database|undefined}
const doc=(text:string)=>({type:"doc",content:[{type:"paragraph",...(text?{content:[{type:"text",text}]}:{})}]});
describe("durable story history",()=>{let directory="";afterEach(()=>{globalThis.textStudioDb?.close();delete globalThis.textStudioDb;delete process.env.DATABASE_URL;vi.resetModules();if(directory)rmSync(directory,{recursive:true,force:true})});
 it("persists branches, selected redo paths, and replay checkpoints",async()=>{directory=mkdtempSync(path.join(tmpdir(),"text-studio-history-"));process.env.DATABASE_URL=`file:${path.join(directory,"history.sqlite")}`;const repository=await import("@/db/repositories/stories");let story=repository.createStory({title:"Branches"});const first=repository.commitDocument(story.id,story.revision,doc("first"));const second=repository.commitDocument(story.id,first.story.revision,doc("second"));const originalSecond=second.nodeId;let selected=repository.selectNode(story.id,second.story.revision,first.nodeId);const alternate=repository.commitDocument(story.id,selected.story.revision,doc("alternate"));expect(repository.resolvedDocument(story.id)).toEqual(doc("alternate"));selected=repository.selectNode(story.id,alternate.story.revision,originalSecond);expect(selected.story.currentNodeId).toBe(originalSecond);expect(repository.resolvedDocument(story.id)).toEqual(doc("second"));story=selected.story;for(let index=0;index<26;index++){const saved=repository.commitDocument(story.id,story.revision,doc(`edit ${index}`));story=saved.story;}const nodes=repository.getNodes(story.id),intermediate=nodes.at(-8)!;expect(repository.resolvedDocument(story.id,intermediate.id)).toEqual(doc("edit 18"));});
 it("uses one generated node identity and scopes request deduplication to a story",async()=>{directory=mkdtempSync(path.join(tmpdir(),"text-studio-request-"));process.env.DATABASE_URL=`file:${path.join(directory,"history.sqlite")}`;const repository=await import("@/db/repositories/stories");const story=repository.createStory({title:"Identity"}),nodeId=crypto.randomUUID(),requestId=crypto.randomUUID(),generated=doc("generated");const first=repository.saveNode(story.id,story.revision,{nodeId,parentId:story.currentNodeId,kind:"generation",steps:[],checkpoint:generated,requestId,documentText:"generated"});const repeated=repository.saveNode(story.id,story.revision,{nodeId,parentId:story.currentNodeId,kind:"generation",steps:[],checkpoint:generated,requestId,documentText:"generated"});expect(repeated.nodeId).toBe(first.nodeId);const other=repository.createStory({title:"Other"});expect(()=>repository.saveNode(other.id,other.revision,{parentId:other.currentNodeId,kind:"generation",steps:[],checkpoint:generated,requestId,documentText:"generated"})).toThrow("REQUEST_ID_CONFLICT");});
 it("stores an edit as the changed span and keeps the editor snapshot light",async()=>{
  directory=mkdtempSync(path.join(tmpdir(),"text-studio-light-"));
  process.env.DATABASE_URL=`file:${path.join(directory,"history.sqlite")}`;
  const repository=await import("@/db/repositories/stories");
  const long="The river ran high that spring. ".repeat(400);
  const paragraphs=(...texts:string[])=>({type:"doc",content:texts.map((text)=>({type:"paragraph",content:[{type:"text",text}]}))});
  const story=repository.createStory({title:"Long"});
  let saved=repository.commitDocument(story.id,story.revision,paragraphs(long,long));
  const edits=[paragraphs(long,"A new line.",long),paragraphs(long,"A new line, changed.",long),paragraphs("Opening. "+long,"A new line, changed.",long),paragraphs("Opening. "+long,"A new line, changed.",long+" The end.")];
  for(const next of edits){
   saved=repository.commitDocument(story.id,saved.story.revision,next);
   expect(repository.resolvedDocument(story.id)).toEqual(next);
  }
  const stored=repository.getNodes(story.id).slice(2).filter((node)=>node.kind==="user-edit"&&!node.checkpointJson);
  expect(stored.length).toBeGreaterThan(0);
  for(const node of stored)expect(node.stepsJson.length).toBeLessThan(long.length);
  const unchanged=repository.commitDocument(story.id,saved.story.revision,edits.at(-1)!);
  expect(unchanged.nodeId).toBe(saved.nodeId);
  const generated=repository.saveNode(story.id,saved.story.revision,{parentId:saved.nodeId,kind:"generation",steps:[],checkpoint:paragraphs("done"),documentText:"done",context:{prompt:long},metadata:{finishReason:"stop"}});
  const snapshot=repository.storySnapshot(story.id);
  expect(snapshot.document).toEqual(paragraphs("done"));
  expect(snapshot.nodes.at(-1)).toEqual({id:generated.nodeId,parentId:saved.nodeId,selectedChildId:null,kind:"generation",createdAt:expect.any(Number),generationMetadata:{finishReason:"stop"}});
  expect(JSON.stringify(snapshot.nodes).length).toBeLessThan(long.length);
  const back=repository.selectNode(story.id,snapshot.story.revision,repository.getNodes(story.id)[3].id);
  expect(back.document).toEqual(edits[1]);
 });
 it("trims branches and replaces history atomically for flatten and reset",async()=>{
  directory=mkdtempSync(path.join(tmpdir(),"text-studio-maintenance-"));
  process.env.DATABASE_URL=`file:${path.join(directory,"history.sqlite")}`;
  const repository=await import("@/db/repositories/stories");
  const story=repository.createStory({title:"Maintenance"});
  const prompt=repository.commitDocument(story.id,story.revision,doc("prompt"));
  const generated=repository.saveNode(story.id,prompt.story.revision,{parentId:prompt.nodeId,kind:"generation",steps:[],checkpoint:doc("prompt generated"),documentText:"prompt generated"});
  const back=repository.selectNode(story.id,generated.story.revision,prompt.nodeId);
  const alternate=repository.commitDocument(story.id,back.story.revision,doc("alternate"));
  const active=repository.selectNode(story.id,alternate.story.revision,generated.nodeId);
  const trimmed=repository.maintainHistory(story.id,active.story.revision,"trim");
  expect(trimmed.nodes.map((node)=>node.id)).toEqual([story.currentNodeId,prompt.nodeId,generated.nodeId]);
  expect(()=>repository.maintainHistory(story.id,active.story.revision,"flatten")).toThrow("REVISION_CONFLICT");
  const reset=repository.maintainHistory(story.id,trimmed.story.revision,"reset-to-prompt");
  expect(reset.nodes).toHaveLength(1);
  expect(reset.story.hasGenerated).toBe(false);
  expect(repository.resolvedDocument(story.id)).toMatchObject({content:[{content:[{text:"prompt",marks:[{type:"origin",attrs:{kind:"prompt",sourceNodeId:""}}]}]}]});
  const edited=repository.commitDocument(story.id,reset.story.revision,doc("flat text"));
  const flattened=repository.maintainHistory(story.id,edited.story.revision,"flatten");
  expect(flattened.nodes).toHaveLength(1);
  expect(repository.resolvedDocument(story.id)).toMatchObject({content:[{content:[{text:"flat text",marks:[{type:"origin",attrs:{kind:"prompt",sourceNodeId:""}}]}]}]});
 });
});
