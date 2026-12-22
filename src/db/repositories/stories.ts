import { copySummaries } from "./summaries";
import { randomUUID } from "node:crypto";
import { db } from "../client";
import { applySteps,branchPath,checkpointDocument,CHECKPOINT_INTERVAL,editSteps,emptyDocument, documentText, replayDocument, shouldCheckpoint, type StoredNode } from "@/lib/editor/history";
import { textStudioSchema } from "@/lib/editor/schema";
import { Transform } from "@tiptap/pm/transform";
import type { ImportedStory } from "@/lib/import-export/story-file";
import { buildLorebookV6, type NovelAILorebookV6 } from "@/lib/lorebook/export";
import { importLorebook, lorebook } from "./lorebook";
import { getAppSettings } from "./ai-settings";
import { environmentDefaultModel } from "../environment-ai";

export type StoryRow = Record<string, any> & { id: string; revision: number; currentNodeId: string; initialNodeId: string };
const now = () => Date.now(); const id = () => randomUUID();
function story(row: Record<string, any>): StoryRow { return { ...row, shelfId: row.shelf_id, connectionId: row.connection_id, modelId: row.model_id, presetId: row.preset_id, currentNodeId: row.current_node_id, initialNodeId: row.initial_node_id, hasGenerated: Boolean(row.has_generated), favorite: Boolean(row.favorite), tags: JSON.parse(String(row.tags_json)), generationSettings: JSON.parse(String(row.generation_settings_json)), contextSettings: JSON.parse(String(row.context_settings_json)) } as unknown as StoryRow; }
function node(row: Record<string, any>) { return { ...row, storyId: row.story_id, parentId: row.parent_id, selectedChildId: row.selected_child_id, stepsJson: row.steps_json, checkpointJson: row.checkpoint_json, sealed: Boolean(row.sealed), requestId: row.request_id, generationMetadataJson: row.generation_metadata_json, contextSnapshotJson: row.context_snapshot_json, createdAt: row.created_at } as unknown as StoredNode; }
export function listStories() { return db.prepare("SELECT * FROM stories ORDER BY updated_at DESC").all().map((r) => story(r as Record<string, any>)); }
export function getStory(storyId: string) { const row = db.prepare("SELECT * FROM stories WHERE id=?").get(storyId) as Record<string, any> | undefined; return row && story(row); }
// Every column of every row, for exports and tests; anything per request should use historyEntries instead.
export function getNodes(storyId: string) { return db.prepare("SELECT * FROM history_nodes WHERE story_id=? ORDER BY created_at,rowid").all(storyId).map((r) => node(r as Record<string, any>)) as StoredNode[]; }
export function findRequestNode(requestId:string){const row=db.prepare("SELECT * FROM history_nodes WHERE request_id=?").get(requestId) as Record<string,any>|undefined;return row?node(row):null;}
// History rows without their stored steps, checkpoints or prompt snapshots: a long story's full rows run to hundreds of megabytes,
// and reading them all blocks the server for over a second. Use this listing to walk branches; read the heavy columns per node.
export type HistoryEntry={id:string;storyId:string;parentId:string|null;selectedChildId:string|null;kind:string;createdAt:number;generationMetadataJson:string|null;hasCheckpoint:boolean;hasContextSnapshot:boolean};
// Every column after a row's steps sits behind them on disk, so reading it walks the row's overflow pages. typeof() and
// octet_length() are answered from the row header, which keeps this listing to a few milliseconds for thousands of nodes.
const LISTING="SELECT id,story_id,parent_id,selected_child_id,kind,created_at,typeof(checkpoint_json)<>'null' AS has_checkpoint,coalesce(octet_length(context_snapshot_json),0)>0 AS has_context_snapshot,typeof(generation_metadata_json)<>'null' AS has_metadata FROM history_nodes WHERE story_id=? ORDER BY created_at,rowid";
// A node's generation metadata is read from disk once per node and kept for this database; the writes after creation, changeNote and addNote, update the cache too.
const metadataCaches=new WeakMap<object,Map<string,string|null>>();
function metadataCache(){let cache=metadataCaches.get(db);if(!cache||cache.size>50_000){cache=new Map();metadataCaches.set(db,cache)}return cache}
function generationMetadata(storyId:string,nodeIds:string[]){
 const cache=metadataCache();
 const missing=nodeIds.filter((nodeId)=>!cache.has(nodeId));
 if(missing.length){const read=db.prepare("SELECT generation_metadata_json FROM history_nodes WHERE id=? AND story_id=?").pluck();for(const nodeId of missing){const value=read.get(nodeId,storyId);if(value!==undefined)cache.set(nodeId,typeof value==="string"?value:null)}}
 return cache;
}
export function historyEntries(storyId:string){
 const rows=db.prepare(LISTING).all(storyId) as Record<string,any>[],metadata=generationMetadata(storyId,rows.flatMap((row)=>row.has_metadata?[row.id as string]:[]));
 return rows.map((row):HistoryEntry=>({id:row.id,storyId:row.story_id,parentId:row.parent_id,selectedChildId:row.selected_child_id,kind:row.kind,createdAt:row.created_at,generationMetadataJson:row.has_metadata?metadata.get(row.id)??null:null,hasCheckpoint:Boolean(row.has_checkpoint),hasContextSnapshot:Boolean(row.has_context_snapshot)}));
}
// The prompt snapshots of just these nodes; each is a few hundred kilobytes for a long story.
export function contextSnapshots(storyId:string,nodeIds:string[]){const read=db.prepare("SELECT context_snapshot_json FROM history_nodes WHERE id=? AND story_id=?").pluck(),snapshots=new Map<string,string>();for(const nodeId of new Set(nodeIds)){const value=read.get(nodeId,storyId) as string|null|undefined;if(value)snapshots.set(nodeId,value)}return snapshots;}
// One node's stored steps, which for a reply are the insertion of its text.
export function nodeSteps(storyId:string,nodeId:string){return db.prepare("SELECT steps_json FROM history_nodes WHERE id=? AND story_id=?").pluck().get(nodeId,storyId) as string|undefined;}
// Replays from the branch's last checkpoint, reading only the rows on that stretch of the branch.
function documentAt(storyId:string,entries:HistoryEntry[],nodeId:string){
 const path=branchPath(entries,nodeId),checkpointOf=db.prepare("SELECT checkpoint_json FROM history_nodes WHERE id=? AND story_id=?").pluck(),stepsOf=db.prepare("SELECT steps_json FROM history_nodes WHERE id=? AND story_id=?").pluck();
 for(let index=path.length-1;index>=0;index--){if(!path[index].hasCheckpoint)continue;const checkpoint=checkpointOf.get(path[index].id,storyId) as string|null;if(checkpoint)return replayDocument(checkpoint,path.slice(index+1).map((item)=>stepsOf.get(item.id,storyId) as string));}
 throw new Error("History checkpoint missing");
}
// The text each node added to its parent's document, such as a generation's reply, for previewing alternatives side by side.
export function addedText(storyId:string,nodeIds:string[]){
 const entries=historyEntries(storyId),byId=new Map(entries.map((entry)=>[entry.id,entry])),parents=new Map<string,ReturnType<typeof textStudioSchema.nodeFromJSON>>(),added:Record<string,string>={};
 for(const nodeId of new Set(nodeIds)){
  const entry=byId.get(nodeId);if(!entry?.parentId)continue;
  let parent=parents.get(entry.parentId);if(!parent){parent=textStudioSchema.nodeFromJSON(documentAt(storyId,entries,entry.parentId));parents.set(entry.parentId,parent)}
  const document=textStudioSchema.nodeFromJSON(documentAt(storyId,entries,nodeId)),start=parent.content.findDiffStart(document.content);
  if(start===null){added[nodeId]="";continue}
  // As in editSteps, an end that runs back past the start means the changed span repeats text; extend it forward.
  const end=parent.content.findDiffEnd(document.content)!,overlap=start-Math.min(end.a,end.b);
  added[nodeId]=document.textBetween(start,Math.max(start,end.b+Math.max(0,overlap)),"\n","\n").trim();
 }
 return added;
}
export function resolvedDocument(storyId: string, nodeId?: string) { const value = getStory(storyId); if (!value) throw new Error("Story not found"); return documentAt(storyId,historyEntries(storyId),nodeId || value.currentNodeId); }
export function createStory(input: { title?: string; shelfId?: string | null; mode?: string }) { const storyId = id(), rootId = id(), t = now(), title = input.title || "Untitled Story", defaults=getAppSettings().settings.defaultModel??environmentDefaultModel(db); const run = db.transaction(() => { db.prepare("INSERT INTO stories (id,shelf_id,title,current_node_id,initial_node_id,mode,connection_id,model_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(storyId, input.shelfId ?? null, title, rootId, rootId, input.mode || "storyteller", defaults?.connectionId??null, defaults?.modelId??"demo", t, t); db.prepare("INSERT INTO history_nodes (id,story_id,kind,steps_json,checkpoint_json,sealed,created_at) VALUES (?,?,?,?,?,?,?)").run(rootId, storyId, "root", "[]", JSON.stringify(emptyDocument), 1, t); }); run(); return getStory(storyId)!; }
// Favourites and shelves only arrange the library. They don't change the story, so they neither need its current revision nor move it:
// an editor open on another device keeps saving after the story is favourited, and the library's copy of the revision may be stale.
const LIBRARY_FIELDS = new Set(["favorite", "shelfId"]);
export function updateStory(storyId: string, expectedRevision: number, patch: Record<string, unknown>) { const current = getStory(storyId); if (!current) throw new Error("Story not found"); const allowed: Record<string, string> = { title: "title", shelfId: "shelf_id", favorite: "favorite", mode: "mode", genre: "genre", memory: "memory", authorsNote: "authors_note", ephemeralContext: "ephemeral_context", systemPrompt: "system_prompt", prefill: "prefill", connectionId: "connection_id", modelId: "model_id", presetId: "preset_id" }; const jsonFields = ["tags", "generationSettings", "contextSettings"] as const; const changing = [...Object.keys(allowed), ...jsonFields].filter((key) => key in patch), libraryOnly = changing.length > 0 && changing.every((key) => LIBRARY_FIELDS.has(key)); if (!libraryOnly && current.revision !== expectedRevision) throw new Error("REVISION_CONFLICT"); const parts: string[] = []; const values: unknown[] = [];
  for (const [key, column] of Object.entries(allowed)) if (key in patch) { parts.push(`${column}=?`); const value = patch[key]; values.push(typeof value === "boolean" ? Number(value) : value); }
  for (const key of jsonFields) if (key in patch) { parts.push(`${key === "tags" ? "tags_json" : key === "generationSettings" ? "generation_settings_json" : "context_settings_json"}=?`); values.push(JSON.stringify(patch[key])); }
  if (!parts.length) return current;
  if (libraryOnly) { parts.push("updated_at=?"); values.push(now(), storyId); db.prepare(`UPDATE stories SET ${parts.join(",")} WHERE id=?`).run(...values); return getStory(storyId)!; }
  parts.push("revision=revision+1", "updated_at=?"); values.push(now(), storyId, expectedRevision); const result = db.prepare(`UPDATE stories SET ${parts.join(",")} WHERE id=? AND revision=?`).run(...values); if (!result.changes) throw new Error("REVISION_CONFLICT"); return getStory(storyId)!;
}
export function deleteStory(storyId: string) { return db.prepare("DELETE FROM stories WHERE id=?").run(storyId).changes > 0; }
function remapLoreReferences(value: unknown, entryIds: Map<string, string>): unknown {
  if (Array.isArray(value)) return value.map((item) => remapLoreReferences(item, entryIds));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const copy = Object.fromEntries(Object.entries(record).map(([key, item]) => [key, remapLoreReferences(item, entryIds)]));
  if (copy.type === "lore" && typeof copy.entryId === "string") copy.entryId = entryIds.get(copy.entryId) ?? copy.entryId;
  return copy;
}
function safeTitle(base: string, suffix = "", max = 240) {
  const limit = Math.max(0, max - suffix.length);
  let cut = Math.min(base.length, limit);
  if (cut > 0 && cut < base.length) {
    const code = base.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  }
  return `${base.slice(0, cut)}${suffix}`;
}
export function duplicateStory(sourceId: string) {
  return db.transaction(() => {
    const source = getStory(sourceId);
    if (!source) throw new Error("Story not found");
    const document = resolvedDocument(sourceId);
    const sourceCategories = db.prepare("SELECT * FROM lorebook_categories WHERE story_id=? ORDER BY position").all(sourceId) as Record<string, any>[];
    const sourceEntries = db.prepare("SELECT * FROM lorebook_entries WHERE story_id=? ORDER BY position").all(sourceId) as Record<string, any>[];
    const categoryIds = new Map(sourceCategories.map((category) => [String(category.id), id()]));
    const entryIds = new Map(sourceEntries.map((entry) => [String(entry.id), id()]));
    const copyTitle = safeTitle(String(source.title ?? ""), " (copy)");
    const copy = createStory({ title: copyTitle, shelfId: source.shelfId as string | null, mode: source.mode as string });

    updateStory(copy.id, copy.revision, {
      title: copyTitle,
      favorite: source.favorite,
      mode: source.mode,
      genre: source.genre,
      tags: source.tags,
      memory: source.memory,
      authorsNote: source.authors_note,
      ephemeralContext: source.ephemeral_context,
      systemPrompt: source.system_prompt,
      prefill: source.prefill,
      connectionId: source.connectionId,
      modelId: source.modelId,
      generationSettings: source.generationSettings,
      contextSettings: source.contextSettings,
    });
    db.prepare("UPDATE history_nodes SET checkpoint_json=?,generation_metadata_json=? WHERE id=?").run(JSON.stringify(document), source.hasGenerated ? JSON.stringify({ hasGeneratedAtRoot: true }) : null, copy.currentNodeId);
    metadataCache().delete(copy.currentNodeId);
    db.prepare("UPDATE stories SET preview=?,has_generated=?,preset_id=? WHERE id=?").run(source.preview, Number(source.hasGenerated), source.preset_id ?? null, copy.id);

    const copiedAt = now();
    for (const category of sourceCategories) {
      db.prepare("INSERT INTO lorebook_categories (id,story_id,name,position,collapsed,enabled,entry_header,use_category_defaults,create_subcontext,default_placement_json,subcontext_placement_json,phrase_bias_groups_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(categoryIds.get(category.id), copy.id, category.name, category.position, category.collapsed, category.enabled, category.entry_header, category.use_category_defaults, category.create_subcontext, category.default_placement_json, category.subcontext_placement_json, category.phrase_bias_groups_json, copiedAt, copiedAt);
    }
    for (const entry of sourceEntries) {
      let conditions: unknown = [];
      try { conditions = JSON.parse(String(entry.conditions_json)); } catch { conditions = []; }
      db.prepare("INSERT INTO lorebook_entries (id,story_id,category_id,name,position,enabled,hidden,always_on,cascade_activation,key_relative,text,keys_json,search_range,context_order,placement_json,conditions_json,phrase_bias_groups_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(entryIds.get(entry.id), copy.id, entry.category_id ? categoryIds.get(entry.category_id) ?? null : null, entry.name, entry.position, entry.enabled, entry.hidden, entry.always_on, entry.cascade_activation, entry.key_relative, entry.text, entry.keys_json, entry.search_range, entry.context_order ?? null, entry.placement_json, JSON.stringify(remapLoreReferences(conditions, entryIds)), entry.phrase_bias_groups_json, copiedAt, copiedAt);
    }
    copySummaries(sourceId, copy.id, entryIds);
    for (const image of db.prepare("SELECT * FROM lorebook_entry_images WHERE story_id=?").all(sourceId) as Record<string, any>[]) { const entryId = entryIds.get(String(image.entry_id)); if (entryId) db.prepare("INSERT INTO lorebook_entry_images (entry_id,story_id,mime,data,updated_at) VALUES (?,?,?,?,?)").run(entryId, copy.id, image.mime, image.data, image.updated_at); }
    return getStory(copy.id)!;
  })();
}

function remapImportedLorebook(lorebook: NovelAILorebookV6): NovelAILorebookV6 {
  const categoryIds = new Map(lorebook.categories.map((category) => [category.id, id()]));
  const entryIds = new Map(lorebook.entries.map((entry) => [entry.id, id()]));
  const remapReferences = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map((item) => remapReferences(item));
    if (!value || typeof value !== "object") return value;
    const record = value as Record<string, unknown>;
    const copy = Object.fromEntries(Object.entries(record).map(([key, item]) => [key, remapReferences(item)]));
    if (copy.type === "lore" && typeof copy.entryId === "string") copy.entryId = entryIds.get(copy.entryId) ?? "";
    return copy;
  };
  const remapOrder = (order: string[]) => order.flatMap((oldId) => {
    const newId = entryIds.get(oldId) ?? categoryIds.get(oldId);
    return newId ? [newId] : [];
  });
  return {
    ...lorebook,
    order: remapOrder(lorebook.order),
    categories: lorebook.categories.map((category) => ({
      ...category,
      id: categoryIds.get(category.id)!,
      order: category.order.flatMap((oldId) => {
        const newId = entryIds.get(oldId);
        return newId ? [newId] : [];
      }),
    })),
    entries: lorebook.entries.map((entry) => ({
      ...entry,
      id: entryIds.get(entry.id)!,
      category: categoryIds.get(entry.category) ?? "",
      advancedConditions: remapReferences(entry.advancedConditions) as typeof entry.advancedConditions,
    })),
  };
}

export function importStory(input: ImportedStory): StoryRow {
  return db.transaction(() => {
    const created = createStory({
      title: input.metadata.title,
      shelfId: null,
      mode: input.metadata.mode,
    });
    const metadata = { ...input.metadata };
    if (metadata.modelId && metadata.modelId !== "demo" && metadata.connectionId === null) {
      const preferredKind = input.modelHint?.backendKind === "openai" ? "llamacpp" : input.modelHint?.backendKind;
      const matched = (preferredKind
        ? db.prepare("SELECT m.connection_id FROM ai_models m JOIN ai_connections c ON c.id=m.connection_id WHERE c.kind=? AND m.model_id=? ORDER BY c.enabled DESC LIMIT 1").get(preferredKind, metadata.modelId)
        : undefined) as { connection_id: string } | undefined
        ?? (db.prepare("SELECT m.connection_id FROM ai_models m JOIN ai_connections c ON c.id=m.connection_id WHERE m.model_id=? ORDER BY c.enabled DESC LIMIT 1").get(metadata.modelId) as { connection_id: string } | undefined);
      if (matched) metadata.connectionId = matched.connection_id;
      else { metadata.connectionId = created.connectionId; metadata.modelId = created.modelId; }
    }
    const updated = updateStory(created.id, created.revision, metadata);
    db.prepare("UPDATE history_nodes SET checkpoint_json=?,generation_metadata_json=? WHERE id=?").run(JSON.stringify(input.document), input.hasGenerated ? JSON.stringify({ hasGeneratedAtRoot: true }) : null, created.currentNodeId);
    metadataCache().delete(created.currentNodeId);
    db.prepare("UPDATE stories SET preview=?,has_generated=?,preset_id=? WHERE id=?").run(documentText(input.document).slice(0, 240), Number(input.hasGenerated), input.presetId, created.id);
    if (input.lorebook) importLorebook(created.id, updated.revision, remapImportedLorebook(input.lorebook));
    return getStory(created.id)!;
  })();
}
export function startAsScenario(storyId:string){
 const source=getStory(storyId);if(!source)throw new Error("Story not found");const book=lorebook(storyId);
 return importStory({metadata:{title:safeTitle(String(source.title??"")," Scenario"),favorite:false,mode:source.mode,genre:source.genre,tags:source.tags,memory:source.memory,authorsNote:source.authors_note,ephemeralContext:"",systemPrompt:source.system_prompt,prefill:source.prefill,connectionId:source.connectionId,modelId:source.modelId,presetId:source.presetId,generationSettings:source.generationSettings,contextSettings:source.contextSettings},document:resolvedDocument(storyId),hasGenerated:false,presetId:source.presetId,lorebook:buildLorebookV6(book.categories,book.entries)});
}
// What the editor is sent: the current document and a light listing of the history. Prompt snapshots stay on the server (the context route reads them).
export type StorySnapshot={story:StoryRow;document:Record<string,unknown>;nodes:Array<{id:string;parentId:string|null;selectedChildId?:string|null;kind?:string;createdAt:number;generationMetadata:unknown}>};
function parsedJson(value:string|null|undefined){if(!value)return null;try{return JSON.parse(value) as unknown}catch{return null}}
// `currentDocument` is the current node's document when the caller already holds it, which saves replaying it.
export function storySnapshot(storyId:string,currentDocument?:Record<string,unknown>):StorySnapshot{const value=getStory(storyId);if(!value)throw new Error("Story not found");const entries=historyEntries(storyId);return{story:value,document:currentDocument??documentAt(storyId,entries,value.currentNodeId),nodes:entries.map((item)=>({id:item.id,parentId:item.parentId,selectedChildId:item.selectedChildId,kind:item.kind,createdAt:item.createdAt,generationMetadata:parsedJson(item.generationMetadataJson)}))}}
const generatedOnPath=(item:{kind?:string;generationMetadataJson?:string|null})=>item.kind==="generation"||Boolean((parsedJson(item.generationMetadataJson) as Record<string,unknown>|null)?.hasGeneratedAtRoot);
// `steps` turn the parent's document into this node's. Pass the resulting `document` (as schema JSON) to have it stored as a
// checkpoint only when the branch is due one, instead of a full copy of the story on every node; `checkpoint` always stores one.
type SaveNodeInput={nodeId?:string;parentId:string;kind:string;steps:unknown[];checkpoint?:unknown;document?:Record<string,unknown>;requestId?:string;metadata?:unknown;context?:unknown;documentText:string};
export function saveNode(storyId:string,expectedRevision:number,data:SaveNodeInput){
 if(data.requestId){const existing=db.prepare("SELECT id,story_id FROM history_nodes WHERE request_id=?").get(data.requestId) as {id:string;story_id:string}|undefined;if(existing){if(existing.story_id!==storyId)throw new Error("REQUEST_ID_CONFLICT");return{nodeId:existing.id,...storySnapshot(storyId)}}}
 const nodeId=data.nodeId??id(),t=now(),metadataJson=data.metadata?JSON.stringify(data.metadata):null;
 db.transaction(()=>{
  const current=getStory(storyId);if(!current||current.revision!==expectedRevision)throw new Error("REVISION_CONFLICT");
  const entries=historyEntries(storyId);if(!entries.some((item)=>item.id===data.parentId))throw new Error("History parent does not belong to story");
  const parentPath=branchPath(entries,data.parentId),checkpoint=data.checkpoint??(data.document&&shouldCheckpoint(entries,data.parentId)?data.document:undefined);
  db.prepare("INSERT INTO history_nodes (id,story_id,parent_id,kind,steps_json,checkpoint_json,sealed,request_id,generation_metadata_json,context_snapshot_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(nodeId,storyId,data.parentId,data.kind,JSON.stringify(data.steps),checkpoint?JSON.stringify(checkpoint):null,1,data.requestId??null,metadataJson,data.context?JSON.stringify(data.context):null,t);
  db.prepare("UPDATE history_nodes SET selected_child_id=? WHERE id=? AND story_id=?").run(nodeId,data.parentId,storyId);
  const hasGenerated=generatedOnPath({kind:data.kind,generationMetadataJson:metadataJson})||parentPath.some(generatedOnPath);
  const result=db.prepare("UPDATE stories SET current_node_id=?,preview=?,has_generated=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?").run(nodeId,data.documentText.slice(0,240),Number(hasGenerated),t,storyId,expectedRevision);if(result.changes!==1)throw new Error("REVISION_CONFLICT");
 })();
 return{nodeId,...storySnapshot(storyId,data.document)};
}
export function selectNode(storyId:string,expectedRevision:number,nodeId:string){
 db.transaction(()=>{const current=getStory(storyId);if(!current)throw new Error("Story not found");if(current.revision!==expectedRevision)throw new Error("REVISION_CONFLICT");const entries=historyEntries(storyId),path=branchPath(entries,nodeId);if(path.some((item)=>item.storyId!==storyId))throw new Error("History node does not belong to story");for(let index=0;index<path.length-1;index++)db.prepare("UPDATE history_nodes SET selected_child_id=? WHERE id=? AND story_id=?").run(path[index+1].id,path[index].id,storyId);const document=documentAt(storyId,entries,nodeId),preview=documentText(document).slice(0,240),hasGenerated=path.some((item)=>item.kind==="generation"||Boolean((parsedJson(item.generationMetadataJson) as Record<string,unknown>|null)?.hasGeneratedAtRoot));const result=db.prepare("UPDATE stories SET current_node_id=?,preview=?,has_generated=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?").run(nodeId,preview,Number(hasGenerated),now(),storyId,expectedRevision);if(result.changes!==1)throw new Error("REVISION_CONFLICT")})();
 return{nodeId,...storySnapshot(storyId)};
}
// Rewrites one private note, or removes it when `replacement` is null, in the generation that wrote it, so every branch that passes
// through that reply sends the change. `text` must still match, so a stale list in another tab cannot change a different note that took its place.
export function changeNote(storyId:string,expectedRevision:number,note:{nodeId:string;eventIndex:number;text:string},replacement:string|null):StorySnapshot{
 db.transaction(()=>{
  const current=getStory(storyId);if(!current)throw new Error("Story not found");if(current.revision!==expectedRevision)throw new Error("REVISION_CONFLICT");
  const stored=db.prepare("SELECT generation_metadata_json FROM history_nodes WHERE id=? AND story_id=?").pluck().get(note.nodeId,storyId) as string|null|undefined;
  const metadata=parsedJson(stored) as {toolEvents?:unknown}|null,events=Array.isArray(metadata?.toolEvents)?metadata.toolEvents as Array<{type?:unknown;text?:unknown}>:null,event=events?.[note.eventIndex];
  if(!metadata||!events||event?.type!=="note"||event.text!==note.text)throw new Error("NOTE_NOT_FOUND");
  const remaining=replacement===null?events.filter((_,index)=>index!==note.eventIndex):events.map((item,index)=>index===note.eventIndex?{...item,text:replacement}:item),json=JSON.stringify({...metadata,toolEvents:remaining.length?remaining:undefined});
  db.prepare("UPDATE history_nodes SET generation_metadata_json=? WHERE id=? AND story_id=?").run(json,note.nodeId,storyId);
  const result=db.prepare("UPDATE stories SET revision=revision+1,updated_at=? WHERE id=? AND revision=?").run(now(),storyId,expectedRevision);if(result.changes!==1)throw new Error("REVISION_CONFLICT");
  metadataCache().set(note.nodeId,json);
 })();
 return storySnapshot(storyId);
}
// Adds a private note the reader wrote to the current version, so it is sent with every reply after it on this branch. While a reply
// is showing the note goes on the version before it instead, so a retry of that reply, which starts from there, still sends it.
export function addNote(storyId:string,expectedRevision:number,text:string):StorySnapshot{
 db.transaction(()=>{
  const current=getStory(storyId);if(!current)throw new Error("Story not found");if(current.revision!==expectedRevision)throw new Error("REVISION_CONFLICT");
  const entry=historyEntries(storyId).find((item)=>item.id===current.currentNodeId);if(!entry)throw new Error("History node not found");
  const targetId=entry.kind==="generation"&&entry.parentId?entry.parentId:entry.id;
  const stored=db.prepare("SELECT generation_metadata_json FROM history_nodes WHERE id=? AND story_id=?").pluck().get(targetId,storyId) as string|null|undefined;
  const parsed=parsedJson(stored),metadata=parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed as {toolEvents?:unknown}:{},events=Array.isArray(metadata.toolEvents)?metadata.toolEvents:[];
  const json=JSON.stringify({...metadata,toolEvents:[...events,{type:"note",text}]});
  db.prepare("UPDATE history_nodes SET generation_metadata_json=? WHERE id=? AND story_id=?").run(json,targetId,storyId);
  const result=db.prepare("UPDATE stories SET revision=revision+1,updated_at=? WHERE id=? AND revision=?").run(now(),storyId,expectedRevision);if(result.changes!==1)throw new Error("REVISION_CONFLICT");
  metadataCache().set(targetId,json);
 })();
 return storySnapshot(storyId);
}
export type HistoryMaintenanceAction="trim"|"flatten"|"reset-to-prompt";

function asPromptDocument(document:Record<string,unknown>){
 const origin=textStudioSchema.marks.origin,mark=origin.create({kind:"prompt",sourceNodeId:""}),source=textStudioSchema.nodeFromJSON(document),transform=new Transform(source);
 transform.removeMark(0,source.content.size,origin);
 transform.doc.descendants((node,pos)=>{if(node.isText)transform.addMark(pos,pos+node.nodeSize,mark)});
 return transform.doc.toJSON() as Record<string,unknown>;
}

export function maintainHistory(storyId:string,expectedRevision:number,action:HistoryMaintenanceAction):StorySnapshot{
 db.transaction(()=>{
  const current=getStory(storyId);
  if(!current)throw new Error("Story not found");
  if(current.revision!==expectedRevision)throw new Error("REVISION_CONFLICT");
  const entries=historyEntries(storyId),path=branchPath(entries,current.currentNodeId);
  if(action==="trim"){
   const ids=path.map((item)=>item.id),slots=ids.map(()=>"?").join(",");
   db.prepare(`DELETE FROM history_nodes WHERE story_id=? AND id NOT IN (${slots})`).run(storyId,...ids);
   db.prepare(`UPDATE history_nodes SET selected_child_id=NULL WHERE story_id=? AND selected_child_id IS NOT NULL AND selected_child_id NOT IN (${slots})`).run(storyId,...ids);
   db.prepare("UPDATE stories SET revision=revision+1,updated_at=? WHERE id=? AND revision=?").run(now(),storyId,expectedRevision);
   return;
  }
  let document:Record<string,unknown>;
  if(action==="reset-to-prompt"){
   const firstGeneration=path.findIndex((item)=>item.kind==="generation");
   const importedGeneratedRoot=firstGeneration===0||Boolean((parsedJson(path[0].generationMetadataJson) as Record<string,unknown>|null)?.hasGeneratedAtRoot);
   if(importedGeneratedRoot)throw new Error("The original prompt is not available for this imported story.");
   document=documentAt(storyId,entries,firstGeneration>0?path[firstGeneration-1].id:current.currentNodeId);
  }else document=documentAt(storyId,entries,current.currentNodeId);
  const checkpoint=asPromptDocument(document),rootId=id(),timestamp=now();
  db.prepare("DELETE FROM history_nodes WHERE story_id=?").run(storyId);
  db.prepare("INSERT INTO history_nodes (id,story_id,parent_id,selected_child_id,kind,steps_json,checkpoint_json,sealed,created_at) VALUES (?,?,NULL,NULL,'root','[]',?,1,?)").run(rootId,storyId,JSON.stringify(checkpoint),timestamp);
  const result=db.prepare("UPDATE stories SET current_node_id=?,initial_node_id=?,has_generated=0,preview=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?").run(rootId,rootId,documentText(checkpoint).slice(0,240),timestamp,storyId,expectedRevision);
  if(!result.changes)throw new Error("REVISION_CONFLICT");
 })();
 return storySnapshot(storyId);
}
// Re-saves a story's history in the current format: each node stores only what changed from its parent, and a full copy of
// the story sits at every CHECKPOINT_INTERVAL-th node down a branch. Older stories saved a whole copy on every edit and reply.
// Every node is checked to replay to exactly the document it had, or nothing is written. Returns the story's stored history size before and after.
export function compactHistory(storyId:string,expectedRevision:number){
 const sizes={before:0,after:0};
 db.transaction(()=>{
  const current=getStory(storyId);if(!current)throw new Error("Story not found");if(current.revision!==expectedRevision)throw new Error("REVISION_CONFLICT");
  const entries=historyEntries(storyId),children=new Map<string|null,HistoryEntry[]>();
  for(const entry of entries){const siblings=children.get(entry.parentId);if(siblings)siblings.push(entry);else children.set(entry.parentId,[entry]);}
  const read=db.prepare("SELECT steps_json,checkpoint_json FROM history_nodes WHERE id=? AND story_id=?"),update=db.prepare("UPDATE history_nodes SET steps_json=?,checkpoint_json=? WHERE id=? AND story_id=?");
  const pending=(children.get(null)??[]).map((entry)=>({entry,parent:null as ReturnType<typeof checkpointDocument>|null,depth:0}));
  let visited=0;
  while(pending.length){
   const {entry,parent,depth}=pending.pop()!,row=read.get(entry.id,storyId) as {steps_json:string;checkpoint_json:string|null};visited++;
   sizes.before+=row.steps_json.length+(row.checkpoint_json?.length??0);
   let document;
   if(row.checkpoint_json){let checkpoint:unknown;try{checkpoint=JSON.parse(row.checkpoint_json)}catch{throw new Error("History checkpoint is invalid")}document=checkpointDocument(checkpoint)}
   else if(parent){let steps:unknown;try{steps=JSON.parse(row.steps_json)}catch{throw new Error("History steps are invalid")}document=applySteps(parent,steps)}
   else throw new Error("History checkpoint missing");
   const steps=parent?editSteps(parent,document):[],keepCheckpoint=depth%CHECKPOINT_INTERVAL===0;
   if(parent&&!applySteps(parent,steps).eq(document))throw new Error("History compaction check failed");
   const stepsJson=JSON.stringify(steps),checkpointJson=keepCheckpoint?row.checkpoint_json??JSON.stringify(document.toJSON()):null;
   sizes.after+=stepsJson.length+(checkpointJson?.length??0);
   if(stepsJson!==row.steps_json||checkpointJson!==row.checkpoint_json)update.run(stepsJson,checkpointJson,entry.id,storyId);
   for(const child of children.get(entry.id)??[])pending.push({entry:child,parent:document,depth:depth+1});
  }
  if(visited!==entries.length)throw new Error("History contains a cycle");
  const result=db.prepare("UPDATE stories SET revision=revision+1,updated_at=? WHERE id=? AND revision=?").run(now(),storyId,expectedRevision);if(result.changes!==1)throw new Error("REVISION_CONFLICT");
 })();
 // Hands the freed pages back to the file system; the history is already saved, so a failure here only leaves the file its old size.
 if(sizes.after<sizes.before)try{db.exec("VACUUM")}catch{}
 return{...storySnapshot(storyId),compacted:sizes};
}
export function listShelves() { return db.prepare("SELECT * FROM shelves ORDER BY position,name").all(); }
export function createShelf(name: string) { const t=now(), shelfId=id(), position=(db.prepare("SELECT COALESCE(MAX(position),-1)+1 AS n FROM shelves").get() as {n:number}).n; db.prepare("INSERT INTO shelves VALUES (?,?,?,?,?)").run(shelfId,name,position,t,t); return db.prepare("SELECT * FROM shelves WHERE id=?").get(shelfId); }
export function updateShelf(shelfId:string,name:string) { db.prepare("UPDATE shelves SET name=?,updated_at=? WHERE id=?").run(name,now(),shelfId); return db.prepare("SELECT * FROM shelves WHERE id=?").get(shelfId); }
export function deleteShelf(shelfId:string) { return db.prepare("DELETE FROM shelves WHERE id=?").run(shelfId).changes>0; }

export function commitDocument(storyId: string, expectedRevision: number, document: Record<string, unknown>, kind = "user-edit") {
  const current = getStory(storyId);
  if (!current) throw new Error("Story not found");
  if (current.revision !== expectedRevision) throw new Error("REVISION_CONFLICT");
  const next=checkpointDocument(document),entries=historyEntries(storyId),prior=documentAt(storyId,entries,current.currentNodeId),priorNode=textStudioSchema.nodeFromJSON(prior);
  const steps=priorNode.eq(next)?[]:editSteps(priorNode,next);
  if(!steps.length)return{nodeId:current.currentNodeId,...storySnapshot(storyId,prior)};
  const nextJson=next.toJSON() as Record<string,unknown>;
  return saveNode(storyId,expectedRevision,{parentId:current.currentNodeId,kind,steps,document:nextJson,documentText:documentText(nextJson)});
}
