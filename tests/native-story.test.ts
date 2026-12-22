import {afterEach,describe,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";import {tmpdir} from "node:os";import path from "node:path";
const doc=(text:string)=>({type:"doc",content:[{type:"paragraph",content:[{type:"text",text}]}]});
describe("native story archive",()=>{let directory="";afterEach(()=>{globalThis.textStudioDb?.close();delete globalThis.textStudioDb;delete process.env.DATABASE_URL;vi.resetModules();if(directory)rmSync(directory,{recursive:true,force:true})});
 it("round-trips every branch with new identities",async()=>{directory=mkdtempSync(path.join(tmpdir(),"text-studio-native-"));process.env.DATABASE_URL=`file:${path.join(directory,"test.sqlite")}`;await import("@/db/migrate");const stories=await import("@/db/repositories/stories"),history=await import("@/lib/editor/history"),native=await import("@/lib/import-export/native-story"),importer=await import("@/db/repositories/native-import");let source=stories.createStory({title:"Branches"});const first=stories.commitDocument(source.id,source.revision,doc("First branch."));source=first.story;const firstId=source.currentNodeId;source=stories.selectNode(source.id,source.revision,source.initialNodeId).story;const second=stories.commitDocument(source.id,source.revision,doc("Second branch."));source=second.story;source=stories.selectNode(source.id,source.revision,firstId).story;const archive=native.buildNativeStory(source.id),copy=importer.importNativeStory(archive),sourceNodes=stories.getNodes(source.id),copyNodes=stories.getNodes(copy.id),sourceTexts=sourceNodes.map((node)=>history.documentText(stories.resolvedDocument(source.id,node.id))).sort(),copyTexts=copyNodes.map((node)=>history.documentText(stories.resolvedDocument(copy.id,node.id))).sort(),sourceIds=new Set(sourceNodes.map((node)=>node.id));expect(copy.id).not.toBe(source.id);expect(copyNodes.some((node)=>sourceIds.has(node.id))).toBe(false);expect(copyTexts).toEqual(sourceTexts);expect(history.documentText(stories.resolvedDocument(copy.id))).toBe("First branch.");expect(JSON.stringify(archive)).not.toMatch(/api_key|base_url|shelfId|revision/)});
 it("normalizes inline-generation nodes from legacy archives",async()=>{
  directory=mkdtempSync(path.join(tmpdir(),"text-studio-native-"));
  process.env.DATABASE_URL=`file:${path.join(directory,"legacy.sqlite")}`;
  await import("@/db/migrate");
  const stories=await import("@/db/repositories/stories"),history=await import("@/lib/editor/history"),native=await import("@/lib/import-export/native-story"),importer=await import("@/db/repositories/native-import");
  let source=stories.createStory({title:"Legacy archive"});
  source=stories.commitDocument(source.id,source.revision,doc("Saved reply.")).story;
  const archive=native.buildNativeStory(source.id),legacy={...archive,nodes:archive.nodes.map((node)=>node.kind==="user-edit"?{...node,kind:"inline-generation"}:node)},normalized=native.validateNativeStory(legacy);
  expect(normalized.nodes.map((node)=>node.kind)).toEqual(["root","generation"]);
  const copy=importer.importNativeStory(normalized);
  expect(stories.getNodes(copy.id).map((node)=>node.kind)).toEqual(["root","generation"]);
  expect(history.documentText(stories.resolvedDocument(copy.id))).toBe("Saved reply.");
 });
});
