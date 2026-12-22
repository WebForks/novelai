import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { readSseEvents } from "@/lib/ai/sse";
import { replyVersions, versionLandings, type VersionNode } from "@/lib/editor/alternatives";

declare global{var textStudioDb:Database.Database|undefined}
const documentWith=(...paragraphs:string[])=>({type:"doc",content:paragraphs.map((text)=>({type:"paragraph",content:[{type:"text",text}]}))});

describe("reply versions",()=>{
 const branchTo=(nodes:VersionNode[],nodeId:string)=>{const byId=new Map(nodes.map((node)=>[node.id,node])),path:VersionNode[]=[];for(let node=byId.get(nodeId);node;node=node.parentId?byId.get(node.parentId):undefined)path.unshift(node);return path};
 // a was retried as a2 (then edited), and deleted (e1) and sent again as b, which was retried as b2; k is an edit kept after b.
 const nodes:VersionNode[]=[
  {id:"root",parentId:null,kind:"root",selectedChildId:"p"},
  {id:"p",parentId:"root",kind:"user-edit",selectedChildId:"a"},
  {id:"a",parentId:"p",kind:"generation",selectedChildId:"e1"},
  {id:"a2",parentId:"p",kind:"generation",selectedChildId:"a2e"},
  {id:"a2e",parentId:"a2",kind:"user-edit",selectedChildId:null},
  {id:"e1",parentId:"a",kind:"user-edit",selectedChildId:"b"},
  {id:"b",parentId:"e1",kind:"generation",selectedChildId:"k",generationMetadata:{replacesNodeId:"a"}},
  {id:"b2",parentId:"e1",kind:"generation",selectedChildId:null,generationMetadata:{replacesNodeId:"a"}},
  {id:"k",parentId:"b",kind:"user-edit",selectedChildId:null},
 ];
 it("offers retries and the replies sent again after a deletion as versions of one reply",()=>{
  const ids=(list:VersionNode[])=>list.map((node)=>node.id);
  expect(ids(replyVersions(nodes,branchTo(nodes,"k")))).toEqual(["a","a2","b","b2"]);
  // Going back to the first version still offers the later ones.
  expect(ids(replyVersions(nodes,branchTo(nodes,"a")))).toEqual(["a","a2","b","b2"]);
  // A reply sent after keeping one is a new reply with versions of its own.
  const later=[...nodes,{id:"c",parentId:"k",kind:"generation",selectedChildId:null}];
  expect(ids(replyVersions(later,branchTo(later,"c")))).toEqual(["c"]);
  expect(replyVersions(nodes,branchTo(nodes,"p"))).toEqual([]);
 });
 it("opens a deleted version as it was written and any other where its branch was left",()=>{
  const byId=new Map(nodes.map((node)=>[node.id,node])),landings=versionLandings(replyVersions(nodes,branchTo(nodes,"k")),byId);
  expect(Object.fromEntries([...landings].map(([id,node])=>[id,node.id]))).toEqual({a:"a",a2:"a2e",b:"k",b2:"b2"});
 });
});

describe("replies sent again and notes the reader adds",()=>{
 let directory="";
 afterEach(()=>{globalThis.textStudioDb?.close();delete globalThis.textStudioDb;delete process.env.DATABASE_URL;vi.resetModules();if(directory)rmSync(directory,{recursive:true,force:true})});
 async function setup(){
  directory=mkdtempSync(path.join(tmpdir(),"text-studio-versions-"));process.env.DATABASE_URL=`file:${path.join(directory,"versions.sqlite")}`;
  const stories=await import("@/db/repositories/stories"),route=await import("@/app/api/stories/[storyId]/generate/route"),history=await import("@/app/api/stories/[storyId]/history/route");
  const created=stories.createStory({title:"Versions"}),storyId=stories.commitDocument(created.id,created.revision,documentWith("Mara opens the blue door.")).story.id;
  const send=async(kind:"generation"|"retry"="generation")=>{const current=stories.getStory(storyId)!,response=await route.POST(new NextRequest(`http://localhost/api/stories/${storyId}/generate`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:current.revision,baseNodeId:current.currentNodeId,kind})}),{params:Promise.resolve({storyId})}),events=[];for await(const record of readSseEvents(response.body!))events.push(JSON.parse(record.data));const done=events.at(-1);expect(done.type).toBe("done");return done as {nodeId:string;metadata:Record<string,unknown>}};
  const commit=(document:Record<string,unknown>)=>stories.commitDocument(storyId,stories.getStory(storyId)!.revision,document);
  const post=(body:Record<string,unknown>)=>history.POST(new NextRequest(`http://localhost/api/stories/${storyId}/history`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:stories.getStory(storyId)!.revision,...body})}),{params:Promise.resolve({storyId})});
  return{stories,storyId,send,commit,post};
 }
 it("records which deleted reply a new reply replaces",async()=>{
  const{stories,storyId,send,commit}=await setup(),{textStudioSchema}=await import("@/lib/editor/schema"),{Transform}=await import("@tiptap/pm/transform");
  const first=await send();
  expect(first.metadata.replacesNodeId).toBeUndefined();
  // The reader deletes the reply, writes a little more, and sends again.
  commit(documentWith("Mara opens the blue door. She waits."));
  const second=await send();
  expect(second.metadata.replacesNodeId).toBe(first.nodeId);
  // A retry of that reply is another version of the same one.
  const retried=await send("retry");
  expect(retried.metadata.replacesNodeId).toBe(first.nodeId);
  // Keeping part of a reply and sending again continues the story.
  const kept=textStudioSchema.nodeFromJSON(stories.resolvedDocument(storyId)),transform=new Transform(kept);let end=0;
  kept.descendants((node,position)=>{if(node.isText&&node.marks.some((mark)=>mark.attrs.kind==="ai"))end=position+node.nodeSize});
  transform.delete(end-10,end);commit(transform.doc.toJSON() as Record<string,unknown>);
  const third=await send();
  expect(third.metadata.replacesNodeId).toBeUndefined();
 });
 it("adds the reader's own private notes to the branch, kept through a retry",async()=>{
  const{stories,storyId,send,commit,post}=await setup(),{prepareGeneration}=await import("@/lib/ai/prepare-generation"),{branchNoteEntries}=await import("@/lib/tools/calls");
  const story=stories.getStory(storyId)!;stories.updateStory(storyId,story.revision,{contextSettings:{tools:{questions:false,notes:true,systemInfo:false,webSearch:false}}});
  const notes=()=>{const snapshot=stories.storySnapshot(storyId);return branchNoteEntries(snapshot.nodes.map((node)=>({id:node.id,parentId:node.parentId,metadata:node.generationMetadata})),snapshot.story.currentNodeId)};
  const prompt=async(kind:"generation"|"retry")=>{const current=stories.getStory(storyId)!;return(await prepareGeneration(storyId,{expectedRevision:current.revision,baseNodeId:current.currentNodeId,kind})).request.messages.map((message)=>message.content).join("\n")};
  expect((await post({addNote:{text:"  "}})).status).toBe(400);
  const prompted=stories.getStory(storyId)!.currentNodeId;
  expect((await post({addNote:{text:" The door is a trap. "}})).status).toBe(200);
  expect(notes()).toEqual([{nodeId:prompted,eventIndex:0,text:"The door is a trap."}]);
  expect(await prompt("generation")).toContain("[Private notes]\n- The door is a trap.");
  // With a reply showing, the note goes on the version before it, so a retry of the reply still sends it.
  const reply=await send();
  expect((await post({addNote:{text:"Mara knows."}})).status).toBe(200);
  expect(notes().map((note)=>[note.nodeId,note.text])).toEqual([[prompted,"The door is a trap."],[prompted,"Mara knows."],[reply.nodeId,"The keeper knows who is knocking."]]);
  expect(await prompt("retry")).toContain("[Private notes]\n- The door is a trap.\n- Mara knows.");
  // A note the reader added is edited and deleted like one the AI wrote.
  const added=notes()[1];
  expect((await post({editNote:added,replacement:"Mara knows everything."})).status).toBe(200);
  expect(notes()[1].text).toBe("Mara knows everything.");
  expect((await post({deleteNote:notes()[0]})).status).toBe(200);
  expect(notes().map((note)=>note.text)).toEqual(["Mara knows everything.","The keeper knows who is knocking."]);
  // A reply deleted and sent again takes the notes it wrote with it, as a retried one does; the reader's own note stays.
  commit(documentWith("Mara opens the blue door."));
  const sent=await prompt("generation");
  expect(sent).toContain("[Private notes]\n- Mara knows everything.");
  expect(sent).not.toContain("The keeper knows who is knocking.");
  const again=await send();
  expect(again.metadata.replacesNodeId).toBe(reply.nodeId);
  expect(notes().map((note)=>[note.nodeId,note.text])).toEqual([[prompted,"Mara knows everything."],[again.nodeId,"The keeper knows who is knocking."]]);
 });
});
