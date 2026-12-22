import type Database from "better-sqlite3";
import type * as AiProvider from "@/lib/ai/provider";
import type { GenerationRequest } from "@/lib/ai/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const calls=vi.hoisted(()=>({requests:[] as GenerationRequest[]}));
vi.mock("@/lib/ai/provider",async(importOriginal)=>{
 const actual=await importOriginal<typeof AiProvider>();
 return{...actual,resolveModel:()=>({model:actual.demoModel,provider:{listModels:()=>[actual.demoModel],async *stream(request:GenerationRequest){calls.requests.push(request);yield{type:"delta" as const,text:"Summary: Mara finds the key."};yield{type:"finish" as const,finishReason:"stop"}}}})};
});
declare global{var textStudioDb:Database.Database|undefined}
const paragraphs=(...lines:string[])=>({type:"doc",content:lines.map((text)=>({type:"paragraph",content:text?[{type:"text",text}]:[]}))});
const LONG="Mara pushed the heavy door open and searched the dusty room until she found the brass key under a loose floorboard.";

describe("automatic paragraph summaries",()=>{
 let directory="";
 afterEach(()=>{globalThis.textStudioDb?.close();delete globalThis.textStudioDb;vi.unstubAllEnvs();vi.resetModules();calls.requests.length=0;if(directory)rmSync(directory,{recursive:true,force:true})});
 it("writes finished paragraphs into the Story Summary entry without touching the story revision",async()=>{
  directory=mkdtempSync(path.join(tmpdir(),"text-studio-summary-"));vi.stubEnv("DATABASE_URL",`file:${path.join(directory,"summary.sqlite")}`);
  const stories=await import("@/db/repositories/stories"),lore=await import("@/db/repositories/lorebook"),job=await import("@/lib/summary/job");
  let story=stories.createStory({title:"Summary"});story=stories.updateStory(story.id,story.revision,{contextSettings:{summary:{enabled:true,sizePercent:20}}});
  story=stories.commitDocument(story.id,story.revision,paragraphs(LONG,"She smiled.","Still typing")).story;
  const settle=async()=>{job.scheduleSummaries(story.id);await vi.waitFor(()=>expect(job.summaryStatus(story.id).running).toBe(false))};
  await settle();
  const entry=()=>lore.lorebook(story.id).entries.find((item)=>item.name==="Story Summary")!;
  expect(job.summaryStatus(story.id).error).toBeNull();
  expect(entry().text).toBe("Mara finds the key.\nShe smiled.");
  expect(entry()).toMatchObject({alwaysOn:true,placement:{prefix:"This is the story summary:\n",insertionOrder:600}});
  expect(calls.requests).toHaveLength(1);
  expect(calls.requests[0].messages[1].content).toContain(LONG);
  expect(stories.getStory(story.id)!.revision).toBe(story.revision);
  const current=entry();lore.updateLoreEntry(story.id,stories.getStory(story.id)!.revision,current.id,{...current,text:"Mara takes the brass key.\nShe smiled."});
  story=stories.getStory(story.id)!;story=stories.commitDocument(story.id,story.revision,paragraphs(LONG,"She smiled.","Still typing","")).story;
  await settle();
  expect(entry().text).toBe("Mara takes the brass key.\nShe smiled.\nStill typing");
  expect(calls.requests).toHaveLength(1);
 });
});
