import type Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import type { LoreEntryInput, LorePlacement } from "@/domain/models";

declare global{var textStudioDb:Database.Database|undefined}
const placement={prefix:"",suffix:"\n",tokenBudget:{unit:"tokens",value:512},reservedTokens:{unit:"tokens",value:32},insertionOrder:500,insertionPosition:-1,trimDirection:"end",maximumTrimType:"sentence",insertionType:"newline"} satisfies LorePlacement;
const document={type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"The public trigger appears."}]}]};

describe("context viewer API",()=>{let directory="";afterEach(()=>{globalThis.textStudioDb?.close();delete globalThis.textStudioDb;delete process.env.DATABASE_URL;vi.resetModules();if(directory)rmSync(directory,{recursive:true,force:true})});
 it("redacts hidden span text and trace details while retaining true allocation counts",async()=>{
  directory=mkdtempSync(path.join(tmpdir(),"text-studio-context-"));process.env.DATABASE_URL=`file:${path.join(directory,"context.sqlite")}`;
  // Dynamic imports are required so the isolated DATABASE_URL is installed before the singleton repositories load.
  const stories=await import("@/db/repositories/stories"),lore=await import("@/db/repositories/lorebook"),route=await import("@/app/api/stories/[storyId]/context/route");let story=stories.createStory({title:"Context"});story=stories.commitDocument(story.id,story.revision,document).story;
  const entry={name:"Private codename",categoryId:null,text:"Never reveal violet-otter-739.",keys:[],enabled:true,hidden:true,alwaysOn:true,cascadeActivation:false,searchRange:1000,placement,conditions:[{type:"true"}],phraseBiasGroups:[]} satisfies LoreEntryInput,created=lore.createLoreEntry(story.id,story.revision,entry);story=stories.getStory(story.id)!;expect(story.revision).toBe(created.storyRevision);
  const request=new NextRequest(`http://localhost/api/stories/${story.id}/context`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({expectedRevision:story.revision,baseNodeId:story.currentNodeId,kind:"generation"})}),response=await route.POST(request,{params:Promise.resolve({storyId:story.id})}),value=await response.json(),serialized=JSON.stringify(value);
  expect(response.status).toBe(200);expect(serialized).not.toContain("violet-otter-739");expect(serialized).not.toContain("Private codename");expect(serialized).toContain("[Hidden Lorebook Entry]");
  expect(value.context.viewer.stages.map((stage:{name:string})=>stage.name)).toEqual(["Fixed","Narrative","Request"]);expect(value.context.viewer.stages.at(-1).usedTokens).toBe(value.context.requestTokens);
  const hidden=value.context.viewer.spans.find((span:{hidden:boolean})=>span.hidden),message=value.context.messages[hidden.messageIndex].content;expect(message.slice(hidden.from,hidden.to)).toBe("[Hidden Lorebook Entry]");
 });
});
